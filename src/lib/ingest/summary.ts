/**
 * The deal summary on the ledger (under "RM protected"): up to three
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

/** Topics the ledger already has a term for (any status) count as mentioned. */
export function mergeTermTopics(
  mentions: ConversationSummary["mentions"],
  termKinds: string[]
): ConversationSummary["mentions"] {
  const out = { ...mentions };
  for (const kind of termKinds) {
    const topic = TERM_TOPIC[kind];
    if (topic) out[topic] = true;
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

  if (deal.summary && deal.summary_mentions && deal.summary_message_count === messageCount) {
    return {
      summary: deal.summary,
      mentions: deal.summary_mentions,
      messageCount,
      updatedAt: deal.summary_updated_at ?? new Date().toISOString(),
    };
  }

  const [{ data: rows, error: msgErr }, { data: terms }] = await Promise.all([
    db.from("messages").select("sender, body, sent_at").eq("deal_id", deal.id).order("sent_at", { ascending: false }).limit(40),
    db.from("terms").select("kind").eq("deal_id", deal.id),
  ]);
  if (msgErr) throw new Error(msgErr.message);
  const messages = redactMessages(
    ((rows ?? []) as { sender: "creator" | "client"; body: string }[]).slice().reverse()
  );
  const fresh = await summarizeConversation(getIlmuConfig(), messages);
  const mentions = mergeTermTopics(fresh.mentions, ((terms ?? []) as { kind: string }[]).map((t) => t.kind));
  const updatedAt = new Date().toISOString();

  const { error: saveErr } = await db
    .from("deals")
    .update({
      summary: fresh.summary,
      summary_mentions: mentions,
      summary_message_count: messageCount,
      summary_updated_at: updatedAt,
    })
    .eq("id", deal.id);
  // without the 0005 columns the summary still shows, it is just not cached
  if (saveErr) console.error(`deal summary not cached: ${saveErr.message}`);

  return { summary: fresh.summary, mentions, messageCount, updatedAt };
}
