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
