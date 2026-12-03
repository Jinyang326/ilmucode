/**
 * Term status settling: the model may mark a term "agreed" or "rejected", but
 * that only counts when the decision is proven by a later message from the
 * other side — the very message the model cites. Otherwise the term falls
 * back to "proposed". This runs after the quote check, in code, so the
 * ledger never records an agreement the chat does not back up.
 */

import type { ExtractedTerm, LedgerMessage } from "./ilmu";
import { checkQuote } from "./quoteCheck";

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
 * term in 2 of 3 runs because the model did not always cite it). A message
 * from the OTHER side, after the proposal, holding one of these short
 * consents, is code-level proof of agreement — the same standard the evidence
 * chain applies, with the dictionary finding the quote the model missed.
 */
const CONSENT_PHRASES = [
  "ok can", "ok ok", "okie", "okay", "okey",
  "可以的", "好的", "好的好的", "好滴", "没问题", "行", "收到", "可以", "好呀", "好哦",
  "can one", "can lah", "can la", "confirm", "confirmed", "deal", "sure",
];

/** Reject phrases from the other side. */
const REJECT_PHRASES = ["cannot", "can't", "不用了", "算了", "不要", "不行", "没办法", "no thanks", "skip"];

function messageHoldsPhrase(body: string, phrases: string[]): string | null {
  const lower = body.toLowerCase();
  for (const p of phrases) {
    // word-boundary-ish match for english, substring for chinese
    const re = /[a-z]/.test(p) ? new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`) : null;
    if (re ? re.test(lower) : lower.includes(p)) return p;
  }
  return null;
}

/**
 * Dictionary settle: after the evidence-chain settle, an agreed/rejected term
 * whose decision the model could not cite gets one more deterministic chance —
 * a later short consent (or rejection) from the other side, quoted from that
 * message. Terms stay proposed when neither is found.
 */
export function settleWithDictionary(
  terms: ExtractedTerm[],
  messagesByIndex: Map<number, LedgerMessage>
): ExtractedTerm[] {
  return terms.map((term) => {
    if (term.status === "agreed" || term.status === "rejected") return term;
    const sourceMsg = messagesByIndex.get(term.sourceMessageIndex);
    if (!sourceMsg) return term;
    for (const [idx, msg] of messagesByIndex) {
      if (idx <= term.sourceMessageIndex) continue;
      if (msg.sender === sourceMsg.sender) continue; // must be the other side
      const consent = messageHoldsPhrase(msg.body, CONSENT_PHRASES);
      if (consent) {
        return { ...term, status: "agreed", decidedInMessageIndex: idx, decisionQuote: consent };
      }
      const reject = messageHoldsPhrase(msg.body, REJECT_PHRASES);
      if (reject) {
        return { ...term, status: "rejected", decidedInMessageIndex: idx, decisionQuote: reject };
      }
    }
    return term;
  });
}
