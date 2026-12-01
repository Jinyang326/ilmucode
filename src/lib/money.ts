/**
 * Money at risk — computed in plain code, never by the LLM, so the RM figures
 * are exact and repeatable.
 */

export type RateCardEntry = { item: string; amount: number };

export type ScopeChange = {
  /** the newly requested work, e.g. "one Douyin video" */
  description: string;
  /** rate-card item this request matches, or null if unmapped */
  matchedItem: string | null;
  /** RM cost of this one request; 0 when no rate-card item matches */
  amount: number;
};

export type MoneyAtRisk = {
  total: number;
  changes: ScopeChange[];
};

/**
 * Match a request description to a rate-card item by word overlap.
 * "Can add one Douyin video?" matches item "Douyin video".
 */
export function matchRateItem(
  request: string,
  card: RateCardEntry[]
): RateCardEntry | null {
  const reqWords = new Set(
    request.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  );
  let best: { entry: RateCardEntry; score: number } | null = null;
  for (const entry of card) {
    const itemWords = entry.item.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    if (itemWords.length === 0) continue;
    const hits = itemWords.filter((w) => reqWords.has(w)).length;
    const score = hits / itemWords.length;
    if (score > 0 && (!best || score > best.score)) {
      best = { entry, score };
    }
  }
  return best && best.score >= 0.5 ? best.entry : null;
}

/** Compute RM at risk for a list of new requests against the creator's rate card. */
export function computeMoneyAtRisk(
  requests: { description: string }[],
  card: RateCardEntry[]
): MoneyAtRisk {
  const changes = requests.map((r) => {
    const item = matchRateItem(r.description, card);
    return {
      description: r.description,
      matchedItem: item?.item ?? null,
      amount: item?.amount ?? 0,
    };
  });
  return {
    total: changes.reduce((sum, c) => sum + c.amount, 0),
    changes,
  };
}

/**
 * RM protected: the sum of money-at-risk on flags the creator acted on
 * (pushed back or re-priced). Accepted flags do not count as protected —
 * she said yes to them. Re-priced flags count at the flag amount, since the
 * ask would have been unpaid work if unchallenged.
 */
export function computeRmProtected(
  outcomes: { amountAtRisk: number; outcome: "pushed_back" | "re_priced" | "accepted"; actedOn: boolean }[]
): number {
  return outcomes
    .filter((o) => o.actedOn && o.outcome !== "accepted")
    .reduce((sum, o) => sum + o.amountAtRisk, 0);
}

/** Format ringgit for the banner, e.g. RM650 or RM1,240.50 */
export function formatRM(n: number): string {
  const fixed = Number.isInteger(n) ? n.toFixed(0) : n.toFixed(2);
  const [int, dec] = fixed.split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `RM${grouped}${dec ? `.${dec}` : ""}`;
}
