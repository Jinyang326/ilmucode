/**
 * Appends new channel messages to an existing deal through the normal
 * pipeline: mask in code, then the ILMU extraction windowed the same way as
 * an import, so no message body is ever seen unmasked by the model.
 */

import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { extractTerms, getIlmuConfig, type LedgerMessage } from "../ilmu";
import { redactMessages, redactNames } from "../redact";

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
  input: { dealId: string; ownerId: string; messages: AppendMessage[]; names: string[] }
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
  const { error: insertErr } = await db.from("messages").insert(rows);
  if (insertErr) throw new Error(insertErr.message);

  // context: the deal's latest messages before the new ones
  const { data: earlier } = await db
    .from("messages")
    .select("sender, body")
    .eq("deal_id", dealId)
    .not("id", "in", `(${rows.map((r) => `"${r.id}"`).join(",")})`)
    .order("sent_at", { ascending: false })
    .limit(CONTEXT_COUNT);
  const context = (earlier ?? []).slice().reverse() as { sender: "creator" | "client"; body: string }[];

  // ledger indices: context keeps its numbers, the new messages continue after it
  const contextLedger: LedgerMessage[] = context.map((m, i) => ({
    index: i,
    sender: m.sender,
    body: m.body,
  }));
  const newLedger: LedgerMessage[] = masked.map((m, i) => ({
    index: context.length + i,
    sender: m.sender,
    body: m.body,
  }));
  const result = await extractTerms(getIlmuConfig(), [...contextLedger, ...newLedger]);
  // keep only terms whose source is a new message; a term on a context message
  // was already extracted when that message arrived
  const newIds = rows.map((r) => r.id);
  const terms = result.terms.filter((t) => newIds[t.sourceMessageIndex]);

  if (terms.length > 0) {
    const { error: termErr } = await db.from("terms").insert(
      terms.map((t) => ({
        deal_id: dealId,
        kind: t.kind,
        description: t.description,
        quote: t.quote,
        source_message_id: newIds[t.sourceMessageIndex],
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
