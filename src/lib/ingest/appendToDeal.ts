/**
 * Appends new channel messages to an existing deal through the normal
 * pipeline: mask in code, then the ILMU extraction windowed the same way as
 * an import, so no message body is ever seen unmasked by the model.
 * Extraction runs BEFORE anything is inserted: if the model call fails, the
 * messages are not stored either, so the next sync retries them whole.
 */

import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { extractTerms, getIlmuConfig, type LedgerMessage } from "../ilmu";
import { redactMessages, redactNames } from "../redact";

export type MessageSource = { kind: "chat" | "screenshots" | "note" | "import"; ref: string };

export type AppendMessage = {
  externalId?: string;
  sender: "creator" | "client";
  sentAt: Date;
  body: string;
};

/** Up to 10 earlier messages of the deal are sent as context with the new ones. */
const CONTEXT_COUNT = 10;

export async function appendToDeal(
  db: SupabaseClient,
  input: {
    dealId: string;
    ownerId: string;
    messages: AppendMessage[];
    names: string[];
    /** where these messages came from (migration 0008), so the campaign can delete them as one item */
    source?: MessageSource;
  }
): Promise<{ added: number; termCount: number }> {
  const { dealId, ownerId, names } = input;

  // existing external ids, so a re-sync (or a webhook racing one) adds nothing twice
  const existing = new Set<string>();
  const { data: stored } = await db
    .from("messages")
    .select("external_id")
    .eq("deal_id", dealId)
    .not("external_id", "is", null);
  for (const row of stored ?? []) existing.add(row.external_id as string);

  const fresh = input.messages.filter(
    (m) => !m.externalId || !existing.has(m.externalId)
  );
  if (fresh.length === 0) return { added: 0, termCount: 0 };

  // mask: pattern rules first, then the peer's and her own name by word
  const masked = redactMessages(fresh).map((m) => ({
    ...m,
    body: redactNames(m.body, names).text,
  }));

  const rows = masked.map((m) => ({
    id: randomUUID(),
    deal_id: dealId,
    sender: m.sender,
    sent_at: m.sentAt.toISOString(),
    body: m.body,
    external_id: m.externalId ?? null,
  }));

  // context: the deal's latest messages, read before anything is inserted
  const { data: earlier } = await db
    .from("messages")
    .select("sender, body")
    .eq("deal_id", dealId)
    .order("sent_at", { ascending: false })
    .limit(CONTEXT_COUNT);
  const context = (earlier ?? []).slice().reverse() as { sender: "creator" | "client"; body: string }[];

  // extract first: if the model call fails, nothing has been saved.
  // ledger indices: context keeps its numbers, the new messages continue after it
  const ledger: LedgerMessage[] = [
    ...context.map((m, i) => ({ index: i, sender: m.sender, body: m.body })),
    ...masked.map((m, i) => ({ index: context.length + i, sender: m.sender, body: m.body })),
  ];
  const result = await extractTerms(getIlmuConfig(), ledger);

  // a term's source index counts the context too: only terms on a NEW message
  // are ours to insert (a term on context was extracted when it arrived)
  const offset = context.length;
  const terms = result.terms.filter((t) => t.sourceMessageIndex >= offset);
  const newIds = rows.map((r) => r.id);

  await insertMessages(db, rows, input.source);

  if (terms.length > 0) {
    const { error: termErr } = await db.from("terms").insert(
      terms.map((t) => ({
        deal_id: dealId,
        kind: t.kind,
        description: t.description,
        quote: t.quote,
        source_message_id: newIds[t.sourceMessageIndex - offset],
        status: t.status,
        amount: t.amount ?? null,
        updated_by: "ai",
      }))
    );
    if (termErr) throw new Error(termErr.message);
  }

  await db.from("deals").update({ updated_at: new Date().toISOString() }).eq("id", dealId).eq("owner_id", ownerId);

  return { added: rows.length, termCount: terms.length };
}

/**
 * Insert message rows with their source when given. Before migration 0008
 * the source columns do not exist: the insert is retried without them, so
 * nothing is lost, the messages just cannot be deleted as one item.
 */
export async function insertMessages(
  db: SupabaseClient,
  rows: Record<string, unknown>[],
  source?: MessageSource
): Promise<void> {
  if (source) {
    const { error } = await db
      .from("messages")
      .insert(rows.map((r) => ({ ...r, source: source.kind, source_ref: source.ref })));
    if (!error) return;
    if (!/source/.test(error.message)) throw new Error(error.message);
  }
  const { error } = await db.from("messages").insert(rows);
  if (error) throw new Error(error.message);
}
