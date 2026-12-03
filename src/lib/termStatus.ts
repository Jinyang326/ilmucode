/**
 * Term status settling: the model may mark a term "agreed" or "rejected", but
 * that only counts when the decision is proven by a later message from the
 * other side — the very message the model cites. Otherwise the term falls
 * back to "proposed". This runs after the quote check, in code, so the
 * ledger never records an agreement the chat does not back up.
 */

import type { ExtractedTerm, LedgerMessage } from "./ilmu";
import { checkQuote } from "./quoteCheck";
import { sameThing } from "./termDedupe";

/**
 * Settle one term's status against the messages of the window it came from.
 * Never changes any field other than status, decidedInMessageIndex and
 * decisionQuote.
 */
export function settleStatus(term: ExtractedTerm, messagesByIndex: Map<number, LedgerMessage>): ExtractedTerm {
  if (term.status !== "agreed" && term.status !== "rejected") {
    return { ...term, decidedInMessageIndex: null, decisionQuote: null };
  }
  const decision = term.decidedInMessageIndex;
  const decidedMsg =
    decision !== null && decision !== undefined ? messagesByIndex.get(decision) : undefined;
  const sourceMsg = messagesByIndex.get(term.sourceMessageIndex);
  const valid =
    decision !== null &&
    decision !== undefined &&
    decidedMsg !== undefined &&
    sourceMsg !== undefined &&
    decision > term.sourceMessageIndex &&
    decidedMsg.sender !== sourceMsg.sender &&
    term.decisionQuote !== null &&
    term.decisionQuote !== undefined &&
    checkQuote(decidedMsg.body, term.decisionQuote).ok;
  if (!valid) return { ...term, status: "proposed", decidedInMessageIndex: null, decisionQuote: null };
  return term;
}

/**
 * Rojak consent phrases (measured drift: "included ya" confirmed the revision
 * term in 2 of 3 runs because the model did not always cite it). A short
 * reply from the OTHER side, right after the proposal, holding one of these
 * clear consents, is code-level proof of agreement — the same standard the
 * evidence chain applies, with the dictionary finding the quote the model
 * missed. Phrases that do not mean yes (收到, bare 行, deal, sure, confirm...)
 * are measured too weak to settle anything and stay out.
 */
const CONSENT_PHRASES = [
  "ok can", "ok ok", "okie", "okay", "okey",
  "可以的", "好的", "好的好的", "好滴", "没问题", "好呀", "好哦", "可以",
  "can one", "can lah", "can la",
];

/** Reject phrases from the other side. A negated consent is a reject too. */
const REJECT_PHRASES = [
  "不行", "不可以", "不好", "not ok", "cannot", "can't",
  "不用了", "算了", "不要", "没办法", "no thanks", "skip",
];

/** A negation right before a consent phrase cancels it ("not sure", "no deal"). */
const NEGATIONS = ["not sure", "不确定", "no deal"];

/** RM amounts in a message, e.g. "RM350" or "RM 380.50". */
const RM_AMOUNT = /rm\s?(\d+(?:\.\d+)?)/gi;

/** The model's amount as a standalone number in the quote (not part of a longer one). */
function quoteHoldsBareNumber(quote: string, amount: number): boolean {
  const escaped = String(amount).replace(".", "\\.");
  return new RegExp(`(^|[^0-9])${escaped}([^0-9]|$)`).test(quote);
}

/**
 * Amount from the quote (measured drift: one run labelled a fee "RM300" with
 * amount 380; another lost 380 and 400 because the quote named them without
 * the "RM" prefix — "380能吗？", "如果能抬到400的话"). After extraction, a fee
 * term's amount only counts when that number appears in its quote, with or
 * without the RM prefix (bare digits count, but not as part of a longer
 * number); otherwise the single RM amount the quote holds is used, and a
 * quote with neither or several RM amounts leaves it unset.
 */
export function amountFromQuote(amount: number | null | undefined, quote: string): number | null {
  if (amount != null && quoteHoldsBareNumber(quote, amount)) return amount;
  const nums = quote.match(RM_AMOUNT);
  if (nums && nums.length === 1) return Number(nums[0].replace(/rm\s?/i, ""));
  return null;
}

function messageHoldsPhrase(body: string, phrases: string[]): string | null {
  const lower = body.toLowerCase();
  for (const p of phrases) {
    // word-boundary-ish match for english, substring for chinese
    const re = /[a-z]/.test(p) ? new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`) : null;
    if (re ? re.test(lower) : lower.includes(p)) return p;
  }
  return null;
}

/** A question is never a decision: ? / ？ / 吗 / 呢 / "can or not". */
function isQuestion(body: string): boolean {
  return /[?？]\s*$/.test(body.trim()) || body.includes("吗") || body.includes("呢") || /can or not/i.test(body);
}

/** Negation before a consent cancels it. */
function hasNegation(body: string): boolean {
  return messageHoldsPhrase(body, NEGATIONS) !== null;
}

/**
 * Dictionary settle: after the evidence-chain settle, an undecided term gets
 * one more deterministic chance — the other side's DIRECT reply right after
 * the proposal (their messages up to the proposer's next message, not any
 * later text in the window), when it clearly says yes or no. Questions never
 * decide, negated consents reject, and a superseded offer of the same kind
 * (a later fee/deadline/payment_date in the same extraction) is never agreed.
 */
export function settleWithDictionary(
  terms: ExtractedTerm[],
  messagesByIndex: Map<number, LedgerMessage>
): ExtractedTerm[] {
  // superseded offers: a fee is one negotiation line (a later fee offer in the
  // same extraction stops the older one being agreed); deadline and
  // payment_date supersede only a later offer of the SAME thing (onsite 25 Nov
  // then onsite 27 Nov), never a different deadline like the posting date
  const superseded = new Set<ExtractedTerm>();
  for (const t of terms) {
    if (t.kind !== "fee" && t.kind !== "deadline" && t.kind !== "payment_date") continue;
    const hasLater = terms.some(
      (other) =>
        other !== t &&
        other.kind === t.kind &&
        other.sourceMessageIndex > t.sourceMessageIndex &&
        (t.kind === "fee" || sameThing(t.description, other.description))
    );
    if (hasLater) superseded.add(t);
  }
  return terms.map((term) => {
    if (term.status !== "proposed" && term.status !== "unclear") return term;
    if (superseded.has(term)) return term;
    const sourceMsg = messagesByIndex.get(term.sourceMessageIndex);
    if (!sourceMsg) return term;
    for (const [idx, msg] of [...messagesByIndex.entries()].sort((a, b) => a[0] - b[0])) {
      // only the other side's reply right after the proposal: their messages
      // up to the next message from the proposer, not any later text
      if (idx <= term.sourceMessageIndex) continue;
      if (msg.sender === sourceMsg.sender) break; // proposer spoke again: the reply window closed
      if (isQuestion(msg.body)) continue;
      // rejects are checked before consents, so an ambiguous both-ways reply counts as a no
      const reject = messageHoldsPhrase(msg.body, REJECT_PHRASES);
      if (reject) {
        return { ...term, status: "rejected", decidedInMessageIndex: idx, decisionQuote: reject };
      }
      const consent = messageHoldsPhrase(msg.body, CONSENT_PHRASES);
      // a negation before a consent cancels it ("not sure, ok can"): no decision here
      if (consent && !hasNegation(msg.body)) {
        return { ...term, status: "agreed", decidedInMessageIndex: idx, decisionQuote: consent };
      }
    }
    return term;
  });
}
