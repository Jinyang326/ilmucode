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
 * Two deadline or payment_date rows naming different days are different
 * offers, never duplicates; a status upgrade also takes the other row's
 * description, so the merged row never pairs one row's words with another
 * row's evidence.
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

/** 1-2 digit runs ("12 Dec" -> "12") and k-form values ("rm1.2k" -> "1200"). */
function smallNumbers(s: string): Set<string> {
  const runs = new Set(
    [...normalizeForQuoteCheck(s).matchAll(/\d+/g)].map((m) => m[0]).filter((r) => r.length <= 2)
  );
  for (const m of s.matchAll(/(\d+(?:[.,]\d+)?)k(?!\p{L})/giu)) {
    const value = String(Math.round(Number(m[1].replace(",", ".")) * 1000));
    if (value.length <= 2) runs.add(value);
  }
  return runs;
}

/**
 * A moved date is never a duplicate (measured: "post by 12 Dec" merged with
 * "can push posting to 15 Dec instead?" and the ledger showed 12 Dec as
 * agreed): two deadline or payment_date rows are different offers when each
 * names a 1-2 digit day or date number the other does not. "15 Dec" vs "post
 * on 15 Dec" share their number, so they stay mergeable; rows naming no
 * small number never conflict.
 */
function datesConflict(a: MergeableTerm, b: MergeableTerm): boolean {
  if (a.kind !== "deadline" && a.kind !== "payment_date") return false;
  const na = smallNumbers(`${a.description} ${a.quote}`);
  const nb = smallNumbers(`${b.description} ${b.quote}`);
  if (na.size === 0 || nb.size === 0) return false;
  return [...na].every((n) => !nb.has(n));
}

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
        !datesConflict(o, t) &&
        (sameThing(o.description, t.description) || outAliases.get(o)?.some((d) => sameThing(d, t.description)))
    );
    if (!dup) {
      out.push({ ...t });
      outAliases.set(out[out.length - 1], [t.description]);
      continue;
    }
    const aliases = outAliases.get(dup) ?? [];
    if (!aliases.includes(t.description)) aliases.push(t.description);
    // keep the better-evidenced status; the evidence comes from the other row,
    // so its description comes along too (the merged row must never say 12 Dec
    // over a quote that says 15 Dec)
    if ((STATUS_RANK[t.status] ?? 0) > (STATUS_RANK[dup.status] ?? 0)) {
      dup.status = t.status;
      dup.description = t.description;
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

/** The absorbed descriptions of each merged row: a later row may match any of them. */
const outAliases = new Map<MergeableTerm, string[]>();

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
