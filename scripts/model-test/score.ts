/**
 * Pure scoring for the model test: checks one run's extracted terms against
 * an expected.json entry. No fs, no network, so score.test.ts can exercise
 * every check type without the API. Failed checks are reported by check name
 * and the row's gap label only — never chat text or quotes.
 */
import { currentTerms } from "@/lib/currentTerms";
import { latestPrice as latestPriceOf } from "@/lib/latestPrice";

export type ScoreTerm = {
  kind: string;
  description: string;
  status: string;
  amount: number | null;
  /** a fee that prices something EXTRA on top of the main fee (extraction addon) */
  addon?: boolean;
  quote: string;
  sourceMessageIndex: number;
  decidedInMessageIndex: number | null;
};

/** One row of a "current" / "currentNot" / "has" / "mustNot" array in expected.json. */
export type ExpectedRow = {
  kind?: string | string[];
  amount?: number;
  status?: string | string[];
  contains?: string | string[];
  gap?: string;
};

/** One chat's entry in expected.json; "about" and "_note" are ignored. */
export type ExpectedEntry = {
  creator?: string;
  about?: string;
  current?: ExpectedRow[];
  currentNot?: ExpectedRow[];
  has?: ExpectedRow[];
  mustNot?: ExpectedRow[];
  maxTerms?: number;
  maxAgreed?: number;
  latestPrice?: { amount?: number | null; gap?: string };
};

const one = (v: string | string[] | undefined): string[] | null =>
  v === undefined ? null : Array.isArray(v) ? v : [v];

function rowMatches(row: ExpectedRow, t: ScoreTerm): boolean {
  const kinds = one(row.kind);
  if (kinds && !kinds.includes(t.kind) && !kinds.includes("any")) return false;
  if (row.amount != null && t.amount !== row.amount) return false;
  const statuses = one(row.status);
  if (statuses && !statuses.includes(t.status)) return false;
  const contains = one(row.contains);
  if (contains && !contains.some((c) => matchesText(t, c))) return false;
  return true;
}

/** "contains" matches the term's description OR its quoted words, case-insensitive. */
function matchesText(t: ScoreTerm, c: string): boolean {
  const needle = c.toLowerCase();
  return t.description.toLowerCase().includes(needle) || t.quote.toLowerCase().includes(needle);
}

/** `current/fee`, `latestPrice (gap 1)`: check name plus the row's gap label, nothing else. */
function label(type: string, kind: string | undefined, gap: string | undefined): string {
  const name = kind ? `${type}/${kind}` : type;
  return gap ? `${name} (gap ${gap})` : name;
}

/**
 * Score one run's terms: every "current" / "currentNot" / "has" / "mustNot" /
 * "maxTerms" / "maxAgreed" / "latestPrice" check in the entry. The current-row
 * checks apply currentTerms first (latest row of each grouped line), and
 * latestPrice is the card's total — the current main fee plus its agreed
 * add-ons, the same latestPrice() GET /api/deals/[id] computes.
 */
export function scoreRun(
  terms: ScoreTerm[],
  expected: ExpectedEntry
): { score: string; failed: string[] } {
  const grouped = currentTerms(terms, (t) => t.sourceMessageIndex);
  const current = grouped.current;
  const failed: string[] = [];
  let checks = 0;

  for (const row of expected.current ?? []) {
    checks += 1;
    if (!current.some((t) => rowMatches(row, t))) failed.push(label("current", one(row.kind)?.[0], row.gap));
  }
  for (const row of expected.currentNot ?? []) {
    checks += 1;
    if (current.some((t) => rowMatches(row, t))) failed.push(label("currentNot", one(row.kind)?.[0], row.gap));
  }
  for (const row of expected.has ?? []) {
    checks += 1;
    if (!terms.some((t) => rowMatches(row, t))) failed.push(label("has", one(row.kind)?.[0], row.gap));
  }
  for (const row of expected.mustNot ?? []) {
    checks += 1;
    if (terms.some((t) => rowMatches(row, t))) failed.push(label("mustNot", one(row.kind)?.[0], row.gap));
  }
  if (expected.maxTerms != null) {
    checks += 1;
    if (terms.length > expected.maxTerms) failed.push("maxTerms");
  }
  if (expected.maxAgreed != null) {
    checks += 1;
    if (terms.filter((t) => t.status === "agreed").length > expected.maxAgreed) failed.push("maxAgreed");
  }
  if (expected.latestPrice != null) {
    checks += 1;
    // the card's total = main fee + agreed add-ons, the same latestPrice()
    // GET /api/deals/[id] uses over the current fee rows
    const currentFees = current.filter((t) => t.kind === "fee");
    const price = latestPriceOf(
      currentFees.map((t) => ({
        id: String(t.sourceMessageIndex),
        kind: t.kind,
        addon: t.addon === true,
        amount: t.amount,
        description: t.description,
        status: t.status,
      }))
    );
    const want = expected.latestPrice.amount;
    const got = price.total ?? price.main?.amount ?? null;
    const amountOk = want === undefined || (price.main != null || price.total != null) && got === want;
    if (price.main == null && price.total == null) failed.push(label("latestPrice", undefined, expected.latestPrice.gap));
    else if (!amountOk) failed.push(label("latestPrice", undefined, expected.latestPrice.gap));
  }
  return { score: checks === 0 ? "n/a" : `${checks - failed.length}/${checks}`, failed };
}
