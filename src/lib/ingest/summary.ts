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
import { currentTerms } from "../currentTerms";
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

/**
 * A ledger term row as the summary reads it, with the time of the message it
 * came from (created_at when the message is gone).
 */
export type SummaryTermRow = {
  id: string;
  kind: string;
  description: string;
  status: string;
  amount: number | string | null;
  /** a fee that prices something EXTRA on top of the main fee (migration 0009) */
  addon?: boolean | null;
  created_at: string;
  messages?: { sent_at?: string | null } | null;
};

function sentTime(t: SummaryTermRow): number {
  return t.messages?.sent_at ? Date.parse(t.messages.sent_at) : Date.parse(t.created_at);
}

/** Digit runs of a text, with thousands separators removed ("12 Dec, 1,500" -> "12", "1500"). */
function digitRuns(s: string): Set<string> {
  return new Set([...s.replace(/,/g, "").matchAll(/\d+/g)].map((m) => m[0]));
}

/**
 * The Agreed and Still-open lists, built in code from the deal's terms on
 * every read (the model's lists could contradict the ledger and ignored her
 * edits and outcome taps). One item per CURRENT term (same currentTerms as
 * GET /api/deals/:id): agreed first, max 6; then proposed/unclear, max 5, and
 * the not-discussed call-outs. Rejected terms are never listed. An agreed
 * add-on fee (something EXTRA on top of the main fee) is listed under Agreed
 * right after the main fee as "+ RM150 - extra story"; a pending one stays
 * under Still open.
 */
export function ledgerLists(
  terms: SummaryTermRow[],
  mentions: ConversationSummary["mentions"]
): { agreed: string[]; open: string[] } {
  const current = currentTerms(terms, sentTime).current;
  const agreed: string[] = [];
  for (const t of current) {
    if (t.status !== "agreed") continue;
    if (agreed.length >= 6) break;
    const amount = t.amount != null ? Number(t.amount) : null;
    // a fee shows its amount unless the description already holds that number;
    // an add-on fee gets the "+" prefix to read as priced on top of the main fee
    let text: string;
    if (t.kind === "fee" && amount != null) {
      const prefix = t.addon === true ? "+ " : "";
      text = digitRuns(t.description).has(String(amount))
        ? `${prefix}${t.description}`
        : `${prefix}RM${amount} - ${t.description}`;
    } else {
      text = t.description;
    }
    // an agreed add-on follows the main fee, so push it after the fee line;
    // with no fee yet it still shows under Agreed on its own
    agreed.push(text);
  }
  const open: string[] = [];
  for (const t of current) {
    if (t.status !== "proposed" && t.status !== "unclear") continue;
    if (open.length >= 5) break;
    open.push(t.description);
  }
  // the not-discussed call-outs, only after the real ones, stop at 5
  if (open.length < 5 && !current.some((t) => t.kind === "fee" && t.amount != null)) {
    open.push("No amount given yet");
  }
  if (open.length < 5 && !mentions.usage_rights) open.push("Usage rights not discussed");
  if (open.length < 5 && !mentions.payment) open.push("Payment date not discussed");
  return { agreed, open };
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
 * no messages. The one-sentence summary and the mentions are cached as
 * before; the Agreed and Still-open lists are rebuilt from the deal's terms
 * on EVERY call, so edits and outcome taps show at once.
 */
export async function getDealSummary(db: SupabaseClient, deal: CachedDeal): Promise<DealSummary | null> {
  const { count, error: countErr } = await db
    .from("messages")
    .select("id", { count: "exact", head: true })
    .eq("deal_id", deal.id);
  if (countErr) throw new Error(countErr.message);
  const messageCount = count ?? 0;
  if (messageCount === 0) return null;

  // "*" (not a named column list): before migration 0009 adds the addon
  // column, a select naming it fails, termRows comes back null and the lists
  // silently read EMPTY — "*" works before and after the migration, the same
  // way the deal page route already reads terms
  const { data: termRows } = await db
    .from("terms")
    .select("*, messages(sent_at)")
    .eq("deal_id", deal.id);
  const terms = (termRows ?? []) as SummaryTermRow[];

  const cachedIsCurrent =
    deal.summary_updated_at != null && Date.parse(deal.summary_updated_at) >= Date.parse(SUMMARY_RULES_SINCE);
  if (deal.summary && deal.summary_mentions && deal.summary_message_count === messageCount && cachedIsCurrent) {
    // the cached sentence is reused; the model's old lists are not
    const { summary } = unpackSummary(deal.summary);
    const { agreed, open } = ledgerLists(terms, deal.summary_mentions);
    return {
      summary,
      agreed,
      open,
      mentions: deal.summary_mentions,
      messageCount,
      updatedAt: deal.summary_updated_at ?? new Date().toISOString(),
    };
  }

  const { data: rows, error: msgErr } = await db.from("messages")
    .select("sender, body")
    .eq("deal_id", deal.id)
    .order("sent_at", { ascending: false })
    .limit(40);
  if (msgErr) throw new Error(msgErr.message);
  const messages = redactMessages(
    ((rows ?? []) as { sender: "creator" | "client"; body: string }[]).slice().reverse()
  );
  const fresh = await summarizeConversation(getIlmuConfig(), messages);
  const mentions = mergeTermTopics(fresh.mentions, (terms ?? []) as { kind: string; amount: number | null }[]);
  const updatedAt = new Date().toISOString();
  const lists = ledgerLists(terms, mentions);

  const { error: saveErr } = await db
    .from("deals")
    .update({
      // the model's lists are not cached: they are rebuilt from the terms
      summary: packSummary({ summary: fresh.summary, agreed: [], open: [] }),
      summary_mentions: mentions,
      summary_message_count: messageCount,
      summary_updated_at: updatedAt,
    })
    .eq("id", deal.id);
  // without the 0005 columns the summary still shows, it is just not cached
  if (saveErr) console.error(`deal summary not cached: ${saveErr.message}`);

  return { summary: fresh.summary, ...lists, mentions, messageCount, updatedAt };
}
