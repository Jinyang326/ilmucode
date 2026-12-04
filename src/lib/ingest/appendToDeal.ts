/**
 * Appends new channel messages to an existing deal through the normal
 * pipeline: mask in code, then the ILMU extraction windowed the same way as
 * an import, so no message body is ever seen unmasked by the model.
 * Extraction runs BEFORE anything is inserted: if the model call fails, the
 * messages are not stored either, so the next sync retries them whole.
 */

import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { extractTerms, getIlmuConfig, type ExtractedTerm, type LedgerMessage } from "../ilmu";
import { redactMessages, redactNames } from "../redact";
import { settleWithDictionary } from "../termStatus";
import { sameThing } from "../termDedupe";

export type MessageSource = { kind: "chat" | "screenshots" | "note" | "import"; ref: string };

export type InsertTermRow = {
  deal_id: string;
  kind: string;
  description: string;
  quote: string;
  source_message_id: string;
  status: string;
  amount: number | null;
  updated_by: string;
  /** a fee that prices something EXTRA on top of the main fee (migration 0009) */
  addon: boolean;
};

/**
 * Insert term rows. Before migration 0009 the addon column does not exist:
 * the insert is retried without it, so nothing breaks until the migration
 * runs — the fee rows just save as the main fee line (same pattern as
 * insertMessages and migration 0008).
 */
export async function insertTerms(db: SupabaseClient, rows: InsertTermRow[]): Promise<void> {
  const { error } = await db.from("terms").insert(rows);
  if (!error) return;
  if (!/addon/.test(error.message)) throw new Error(error.message);
  const withoutAddon = rows.map((r) => {
    const { addon, ...rest } = r;
    void addon;
    return rest;
  });
  const { error: retryErr } = await db.from("terms").insert(withoutAddon);
  if (retryErr) throw new Error(retryErr.message);
}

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
): Promise<{ added: number; termCount: number; settled: number }> {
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
  if (fresh.length === 0) return { added: 0, termCount: 0, settled: 0 };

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

  // context: the deal's latest messages with their ids, read before anything
  // is inserted — their stored pending terms are settled against the new
  // messages below (her live "ok can" reply to an earlier "RM500?")
  const { data: earlier } = await db
    .from("messages")
    .select("id, sender, body")
    .eq("deal_id", dealId)
    .order("sent_at", { ascending: false })
    .limit(CONTEXT_COUNT);
  const context = (earlier ?? []).slice().reverse() as { id: string; sender: "creator" | "client"; body: string }[];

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

  // stored pending AI rows on the context messages: they may be settled by
  // the model result or by the dictionary pass below; a row she wrote or
  // decided (updated_by = "creator", agreed, rejected) is never touched
  const { data: storedRows } = await db
    .from("terms")
    .select("id, kind, description, amount, source_message_id, status, updated_by")
    .eq("deal_id", dealId);
  const contextIds = new Set(context.map((m) => m.id));
  const idToIndex = new Map(context.map((m, i) => [m.id, i]));
  const storedTerms = (storedRows ?? []).filter(
    (r): r is StoredTermRow & { updated_by: string } =>
      r.updated_by === "ai" && (r.status === "proposed" || r.status === "unclear") && contextIds.has(r.source_message_id)
  );
  const ledgerByIndex = new Map(ledger.map((m) => [m.index, m]));

  // a term on a context message whose decision is in the new messages: the
  // stored pending row for that message is settled with the model's evidence
  const settledUpdates = new Map<string, string>();
  for (const t of result.terms) {
    if (t.sourceMessageIndex >= offset) continue;
    if (t.status !== "agreed" && t.status !== "rejected") continue;
    if (t.decidedInMessageIndex == null || t.decidedInMessageIndex < offset) continue;
    const sourceId = context[t.sourceMessageIndex]?.id;
    // the stored row on that same context message, else the same thing — but
    // two fee rows with different amounts are different offers, never the
    // same thing (same rule as the dedupe: "RM500 for 1 reel" and
    // "RM450 for 1 reel" are similar descriptions, different offers)
    let candidates = storedTerms.filter((s) => s.kind === t.kind && s.source_message_id === sourceId);
    if (candidates.length === 0) {
      candidates = storedTerms.filter(
        (s) =>
          s.kind === t.kind &&
          sameThing(s.description, t.description) &&
          !(t.kind === "fee" && feeAmountsDiffer(s.amount, t.amount))
      );
    }
    for (const s of candidates) settledUpdates.set(s.id, t.status);
  }

  // a code-only pass that needs no model: a stored pending row whose source is
  // a context message is settled by the dictionary over context + new messages
  for (const row of storedTerms) {
    if (settledUpdates.has(row.id)) continue;
    const idx = idToIndex.get(row.source_message_id);
    if (idx === undefined) continue;
    const settled = settleWithDictionary(
      [
        {
          kind: row.kind as ExtractedTerm["kind"],
          description: row.description,
          quote: "",
          status: "proposed",
          sourceMessageIndex: idx,
        },
      ],
      ledgerByIndex
    )[0];
    if (settled.status === "agreed" || settled.status === "rejected") {
      settledUpdates.set(row.id, settled.status);
    }
  }

  for (const [id, status] of settledUpdates) {
    const { error: err } = await db
      .from("terms")
      .update({ status, updated_at: new Date().toISOString() })
      .eq("id", id);
    if (err) throw new Error(err.message);
  }

  if (terms.length > 0) {
    await insertTerms(
      db,
      terms.map((t) => ({
        deal_id: dealId,
        kind: t.kind,
        description: t.description,
        quote: t.quote,
        source_message_id: newIds[t.sourceMessageIndex - offset],
        status: t.status,
        amount: t.amount ?? null,
        updated_by: "ai",
        addon: t.kind === "fee" ? t.addon === true : false,
      }))
    );
  }

  await db.from("deals").update({ updated_at: new Date().toISOString() }).eq("id", dealId).eq("owner_id", ownerId);

  return { added: rows.length, termCount: terms.length, settled: settledUpdates.size };
}

type StoredTermRow = {
  id: string;
  kind: string;
  description: string;
  amount: number | string | null;
  source_message_id: string;
  status: string;
};

/** Two fee amounts differ: both named and not equal (a missing one is not a difference). */
function feeAmountsDiffer(stored: number | string | null, model: number | null | undefined): boolean {
  if (stored == null || model == null) return false;
  return Number(stored) !== model;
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
