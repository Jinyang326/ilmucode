/**
 * Current value plus history (display and comparison, no schema change):
 * a deal usually has ONE fee, so the fee rows of a deal form a single
 * negotiation line — the latest row by its source message time is the
 * current value, the earlier rows are its history. Deadline and payment_date
 * instead usually come as SEVERAL different things (draft due, posting date,
 * onsite date): their rows join a line only when they describe the same
 * thing, so different deadlines each stay current. Every other kind passes
 * through unchanged. The deal page shows one row per current term with the
 * history collapsed into a small line, and every ledger comparison (confirm,
 * outcome, before-you-reply) judges against the current rows only.
 */

import { sameThing } from "./termDedupe";

/** The kinds whose rows can form negotiation lines with history. */
export const GROUPED_KINDS = ["fee", "deadline", "payment_date"] as const;

export type CurrentTerms<T> = {
  /** one row per current value; a grouped kind contributes its latest row only */
  current: T[];
  /** the earlier rows of the same line, oldest first, for a current row */
  historyOf: (t: T) => T[];
};

export function currentTerms<T extends { kind: string; description: string }>(
  terms: T[],
  timeOf: (t: T) => number
): CurrentTerms<T> {
  // lineOf: the negotiation line each grouped row belongs to (row -> line)
  const lineOf = new Map<T, T[]>();
  for (const kind of GROUPED_KINDS) {
    const ofKind = terms.filter((t) => t.kind === kind);
    if (ofKind.length === 0) continue;
    if (kind === "fee") {
      for (const t of ofKind) lineOf.set(t, ofKind);
      continue;
    }
    // deadline and payment_date: rows join a line only when they describe the
    // same thing (onsite 25 Nov then onsite 27 Nov); a draft deadline and a
    // posting date are different things and each keeps its own current row
    const lines: T[][] = [];
    for (const t of ofKind) {
      const line = lines.find((l) => l.some((m) => sameThing(m.description, t.description)));
      if (line) line.push(t);
      else lines.push([t]);
    }
    for (const l of lines) for (const t of l) lineOf.set(t, l);
  }
  return {
    current: terms.filter((t) => {
      const line = lineOf.get(t);
      // current = the latest row of its line; rows without a line pass through
      return line === undefined || !line.some((x) => x !== t && timeOf(x) > timeOf(t));
    }),
    historyOf: (t: T) => {
      const line = lineOf.get(t);
      if (line === undefined) return [];
      if (line.some((x) => x !== t && timeOf(x) > timeOf(t))) return [];
      return line.filter((x) => x !== t).sort((a, b) => timeOf(a) - timeOf(b));
    },
  };
}
