/**
 * Term dedup: the model extracts the same real-world thing as several rows
 * ("Raw files" proposed, "RM200 extra for raw files" agreed, ...) — measured
 * on real chats, this is the main reason the ledger LOOKS unstable even
 * though each row is individually stable. One thing must be one row.
 *
 * Merging is deterministic code: two terms are the same thing when their
 * descriptions share >= 60% of the longer one's content words. The merged
 * row keeps the best-evidenced status (agreed/rejected need a decision
 * message; proposed/unclear rank below) and the first non-null amount.
 */

import { normalizeForQuoteCheck } from "./quoteCheck";

/** Statuses ranked by evidence strength for merging. */
const STATUS_RANK: Record<string, number> = {
  agreed: 4,
  rejected: 3,
  proposed: 2,
  unclear: 1,
};

export type MergeableTerm = {
  kind: string;
  description: string;
  status: string;
  amount?: number | null;
  /** a fee that prices something EXTRA on top of the main fee (extraction addon, default false) */
  addon?: boolean;
  quote: string;
  sourceMessageIndex: number;
  decidedInMessageIndex?: number | null;
  decisionQuote?: string | null;
};

// filler words never carry meaning in term descriptions; numbers and
// currency codes always do ("12 dec", "rm500")
const FILLER = new Set(["the", "and", "for", "too", "with", "her", "his", "you", "our", "are", "was", "will", "can", "per", "extra", "additional"]);

function contentWords(s: string): string[] {
  return normalizeForQuoteCheck(s)
    .split(" ")
    .filter((w) => w.length > 1 && !FILLER.has(w));
}

/**
 * Same-thing test. Two directions, either one counts:
 *  - containment: every content word of the SHORTER description appears in the
 *    longer one ("Raw files" inside "Raw files to be provided too")
 *  - overlap: >= 60% of the longer one's words are shared ("RM200 extra for
 *    raw files" vs "Raw files, extra RM200")
 */
export function sameThing(a: string, b: string): boolean {
  const wa = contentWords(a);
  const wb = contentWords(b);
  if (wa.length === 0 || wb.length === 0) return false;
  const [shorter, longer] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
  const longSet = new Set(longer);
  const allShortInLong = shorter.every((w) => longSet.has(w));
  if (allShortInLong) return true;
  const shortSet = new Set(shorter);
  const hits = longer.filter((w) => shortSet.has(w)).length;
  return hits / longer.length >= 0.6;
}

/** Merge duplicate extractions into one row per real thing. Order-preserving. */
export function dedupeTerms<T extends MergeableTerm>(terms: T[]): T[] {
  const out: T[] = [];
  for (const t of terms) {
    // two fee rows with different non-null amounts are different offers, never
    // duplicates (measured: the merge kept the max amount with the other row's
    // quote). currentTerms builds the history line from both. An add-on fee
    // and a non-add-on fee are different things too: the add-on is priced on
    // top of the main fee, never a renegotiation of it.
    const dup = out.find(
      (o) =>
        o.kind === t.kind &&
        !(o.kind === "fee" && o.amount != null && t.amount != null && o.amount !== t.amount) &&
        !(o.kind === "fee" && Boolean(o.addon) !== Boolean(t.addon)) &&
        sameThing(o.description, t.description)
    );
    if (!dup) {
      out.push({ ...t });
      continue;
    }
    // keep the better-evidenced status
    if ((STATUS_RANK[t.status] ?? 0) > (STATUS_RANK[dup.status] ?? 0)) {
      dup.status = t.status;
      dup.quote = t.quote;
      dup.sourceMessageIndex = t.sourceMessageIndex;
      dup.decidedInMessageIndex = t.decidedInMessageIndex ?? null;
      dup.decisionQuote = t.decisionQuote ?? null;
    }
    // fill a missing amount of the row that carries one
    if (dup.amount == null && t.amount != null) dup.amount = t.amount;
  }
  return out;
}

/**
 * Shared message-to-term matching (C-fix): confirm-lock, outcome taps and
 * before-you-reply all need "does this text talk about this ledger term?".
 * They previously each had their own 60% threshold; now they share one
 * function — and callers report unmatched cases to the user instead of
 * silently doing nothing.
 */
export function textMentionsTerm(text: string, termDescription: string): boolean {
  return sameThing(text, termDescription);
}

/** Match a text against many terms; returns matching indexes and whether all inputs found a home. */
export function matchTermsToText<T extends { description: string }>(
  text: string,
  terms: T[]
): { matched: T[]; unmatchedHappened: boolean } {
  const matched = terms.filter((t) => textMentionsTerm(text, t.description));
  return { matched, unmatchedHappened: terms.length > 0 && matched.length === 0 };
}
