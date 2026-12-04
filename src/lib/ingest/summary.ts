/**
 * The deal summary on the ledger (under "Latest price"): up to three
 * sentences on who the client is, what is agreed and what is still open,
 * plus which deal topics the chat covers — usage rights included — whether
 * those terms are agreed or only proposed. Written by ILMU from the deal's
 * stored messages (masked again before the call), cached on the deal and
 * rewritten when its message count changes.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { getIlmuConfig, summarizeConversation, type ConversationSummary } from "../ilmu";
import { redactMessages } from "../redact";

export type DealSummary = ConversationSummary & { messageCount: number; updatedAt: string };

/**
 * When the summary rules last changed. A cached summary written before this
 * is rewritten once, so a fix to the rules reaches deals already summarized.
 * 4 Dec 2026: fee counts only with a concrete amount or rate; one sentence
 * plus agreed / open lists, never cut short.
 */
export const SUMMARY_RULES_SINCE = "2026-12-04T03:00:00Z";

/**
 * deals.summary holds the structured summary as JSON ({ text, agreed, open });
 * an older plain-text summary still reads, as text with empty lists.
 */
export function packSummary(s: { summary: string; agreed: string[]; open: string[] }): string {
  return JSON.stringify({ text: s.summary, agreed: s.agreed, open: s.open });
}

export function unpackSummary(stored: string): { summary: string; agreed: string[]; open: string[] } {
  try {
    const j = JSON.parse(stored) as { text?: unknown; agreed?: unknown; open?: unknown };
    if (j && typeof j.text === "string") {
      const list = (x: unknown) => (Array.isArray(x) ? x.filter((i): i is string => typeof i === "string") : []);
      return { summary: j.text, agreed: list(j.agreed), open: list(j.open) };
    }
  } catch {
    // plain text from before the structured summary
  }
  return { summary: stored, agreed: [], open: [] };
}

type CachedDeal = {
  id: string;
  summary?: string | null;
  summary_mentions?: ConversationSummary["mentions"] | null;
  summary_message_count?: number | null;
  summary_updated_at?: string | null;
};

/** A ledger term kind → the summary topic it proves was mentioned. */
const TERM_TOPIC: Record<string, keyof ConversationSummary["mentions"] | undefined> = {
  fee: "fee",
  deliverable: "deliverables",
  deadline: "deadline",
  usage_rights: "usage_rights",
  payment_date: "payment",
  revisions: "revisions",
};

/**
 * Topics the ledger already has a term for (any status) count as mentioned —
 * except a fee term with no amount ("price to be discussed"), which is not a fee.
 */
export function mergeTermTopics(
  mentions: ConversationSummary["mentions"],
  terms: { kind: string; amount?: number | null }[]
): ConversationSummary["mentions"] {
  const out = { ...mentions };
  for (const t of terms) {
    const topic = TERM_TOPIC[t.kind];
    if (!topic) continue;
    if (t.kind === "fee" && (t.amount == null || Number.isNaN(Number(t.amount)))) continue;
    out[topic] = true;
  }
  return out;
}

/**
 * The deal's summary: the cached one when the message count is unchanged,
 * otherwise a fresh one (saved when the columns exist). null for a deal with
 * no messages.
 */
export async function getDealSummary(db: SupabaseClient, deal: CachedDeal): Promise<DealSummary | null> {
  const { count, error: countErr } = await db
    .from("messages")
    .select("id", { count: "exact", head: true })
    .eq("deal_id", deal.id);
  if (countErr) throw new Error(countErr.message);
  const messageCount = count ?? 0;
  if (messageCount === 0) return null;

  const cachedIsCurrent =
    deal.summary_updated_at != null && Date.parse(deal.summary_updated_at) >= Date.parse(SUMMARY_RULES_SINCE);
  if (deal.summary && deal.summary_mentions && deal.summary_message_count === messageCount && cachedIsCurrent) {
    return {
      ...unpackSummary(deal.summary),
      mentions: deal.summary_mentions,
      messageCount,
      updatedAt: deal.summary_updated_at ?? new Date().toISOString(),
    };
  }

  const [{ data: rows, error: msgErr }, { data: terms }] = await Promise.all([
    db.from("messages").select("sender, body, sent_at").eq("deal_id", deal.id).order("sent_at", { ascending: false }).limit(40),
    db.from("terms").select("kind, amount").eq("deal_id", deal.id),
  ]);
  if (msgErr) throw new Error(msgErr.message);
  const messages = redactMessages(
    ((rows ?? []) as { sender: "creator" | "client"; body: string }[]).slice().reverse()
  );
  const fresh = await summarizeConversation(getIlmuConfig(), messages);
  const mentions = mergeTermTopics(fresh.mentions, (terms ?? []) as { kind: string; amount: number | null }[]);
  const updatedAt = new Date().toISOString();

  const { error: saveErr } = await db
    .from("deals")
    .update({
      summary: packSummary(fresh),
      summary_mentions: mentions,
      summary_message_count: messageCount,
      summary_updated_at: updatedAt,
    })
    .eq("id", deal.id);
  // without the 0005 columns the summary still shows, it is just not cached
  if (saveErr) console.error(`deal summary not cached: ${saveErr.message}`);

  return { summary: fresh.summary, agreed: fresh.agreed, open: fresh.open, mentions, messageCount, updatedAt };
}
