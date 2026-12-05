/**
 * Current value plus history (display and comparison, no schema change):
 * a deal usually has ONE fee, so the fee rows of a deal form a single
 * negotiation line — the latest row by its source message time is the
 * current value, the earlier rows are its history. A fee marked as an
 * add-on (something EXTRA on top of the main fee) is NOT part of that line:
 * each add-on groups with the rows of the same add-on thing on its own
 * ("RM150 for the extra story" then "RM180 for the extra story"). Deadline
 * and payment_date instead usually come as SEVERAL different things (draft
 * due, posting date, onsite date): their rows join a line only when they
 * describe the same thing — directly, or by sharing one purpose (posting,
 * onsite, draft) — so different deadlines each stay current. Every other
 * kind passes through unchanged. The deal page shows one row per current
 * term with the history collapsed into a small line, and every ledger
 * comparison (confirm, outcome, before-you-reply) judges against the
 * current rows only.
 */

import { normalizeForQuoteCheck } from "./quoteCheck";
import { sameThing } from "./termDedupe";

/** The kinds whose rows can form negotiation lines with history. */
export const GROUPED_KINDS = ["fee", "deadline", "payment_date"] as const;

/** Words that name what a deadline or payment_date row is about. */
const PURPOSE_WORDS: Record<string, string[]> = {
  posting: ["post", "posting", "publish", "live", "upload", "发布"],
  onsite: ["onsite", "on-site", "shoot", "shooting", "filming", "event", "拍", "拍摄"],
  draft: ["draft", "script", "submission", "初稿", "草稿"],
};

/** Does the word match an english keyword, with its simple suffixes ("posts", "posting", "on-site")? */
function wordMatchesKeyword(word: string, keyword: string): boolean {
  if (!/^[a-z]+$/.test(keyword)) return false;
  return word === keyword || word === `${keyword}s` || word === `${keyword}ing` || word === `${keyword}ed`;
}

/**
 * The one purpose a deadline or payment_date description is about: posting,
 * onsite or draft (measured: "Post by 12 Dec" and "Push posting to 15 Dec"
 * are the same posting deadline renegotiated, but sameThing alone does not
 * join them). A description naming several purposes, or none, has no
 * purpose and never joins by this rule.
 */
export function purposeOf(description: string): "posting" | "onsite" | "draft" | null {
  const norm = normalizeForQuoteCheck(description);
  const words = norm.split(" ").filter(Boolean);
  const found = new Set<string>();
  for (const [purpose, keywords] of Object.entries(PURPOSE_WORDS)) {
    for (const keyword of keywords) {
      // an english keyword matches a word with its simple suffixes; a hyphen
      // keyword matches the normalized phrase; anything else (chinese) is a
      // substring of the normalized text
      if (/^[a-z]+$/.test(keyword)) {
        if (words.some((w) => wordMatchesKeyword(w, keyword))) found.add(purpose);
      } else if (norm.includes(keyword)) found.add(purpose);
    }
  }
  return found.size === 1 ? ([...found][0] as "posting" | "onsite" | "draft") : null;
}

export type CurrentTerms<T> = {
  /** one row per current value; a grouped kind contributes its latest row only */
  current: T[];
  /** the earlier rows of the same line, oldest first, for a current row */
  historyOf: (t: T) => T[];
};

export function currentTerms<T extends { kind: string; description: string; addon?: boolean | null }>(
  terms: T[],
  timeOf: (t: T) => number
): CurrentTerms<T> {
  // lineOf: the negotiation line each grouped row belongs to (row -> line)
  const lineOf = new Map<T, T[]>();
  for (const kind of GROUPED_KINDS) {
    const ofKind = terms.filter((t) => t.kind === kind);
    if (ofKind.length === 0) continue;
    if (kind === "fee") {
      // an add-on fee (something EXTRA on top of the main fee) is not part of
      // the main fee line: each add-on forms its own line with the rows of
      // the same add-on thing ("RM150 for the extra story" -> "RM180 for the
      // extra story"), so a re-priced add-on replaces its own earlier price
      // and never the campaign price
      const mainLine = ofKind.filter((t) => t.addon !== true);
      for (const t of mainLine) lineOf.set(t, mainLine);
      const addonLines: T[][] = [];
      for (const t of ofKind.filter((t) => t.addon === true)) {
        const line = addonLines.find((l) => l.some((m) => sameThing(m.description, t.description)));
        if (line) line.push(t);
        else addonLines.push([t]);
      }
      for (const l of addonLines) for (const t of l) lineOf.set(t, l);
      continue;
    }
    // deadline and payment_date: rows join a line only when they describe the
    // same thing (onsite 25 Nov then onsite 27 Nov) or share one purpose
    // (posting, onsite, draft); a draft deadline and a posting date name
    // different purposes and each keeps its own current row
    const lines: T[][] = [];
    for (const t of ofKind) {
      const purpose = purposeOf(t.description);
      const line = lines.find(
        (l) =>
          l.some((m) => sameThing(m.description, t.description)) ||
          (purpose !== null && l.some((m) => purposeOf(m.description) === purpose))
      );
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
