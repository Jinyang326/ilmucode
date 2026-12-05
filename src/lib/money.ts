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

/** Format ringgit for the banner, e.g. RM650 or RM1,240.50 */
export function formatRM(n: number): string {
  const fixed = Number.isInteger(n) ? n.toFixed(0) : n.toFixed(2);
  const [int, dec] = fixed.split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `RM${grouped}${dec ? `.${dec}` : ""}`;
}

/** The few figures the Money tab shows, computed from the home page's cards. */
export type MoneyCard = {
  id: string;
  /** the latest price total (main fee + agreed add-ons); null when no fee yet */
  fee: number | null;
  /** the latest price row's status is "agreed" */
  feeAgreed: boolean;
  /** the campaign's creation date, for the month bucket */
  created_at: string;
  /** when the brand paid; null = not paid yet */
  paidAt: string | null;
  /** the amount recorded when it was marked paid (migration 0011); null = none */
  paidAmount?: number | null;
};

export type MoneyTotals = {
  /** agreed fee of this month's campaigns that have one */
  agreedThisMonth: number;
  /** fees waiting to come in: agreed not paid (sure) + still negotiating (maybe) */
  expectedLater: number;
  /** the "sure" part of Expected later */
  expectedSure: number;
  /** the "maybe" part of Expected later: fee set, not agreed, not paid */
  expectedMaybe: number;
  /** the campaigns behind expectedMaybe — the "still negotiating" count */
  stillNegotiating: number;
  /** what the brand has actually paid (paid_amount, falling back to the fee) */
  received: number;
};

/**
 * The Money tab's maths, in one pure function so the numbers can never
 * disagree: "Still negotiating" and its RM figure come from the exact same
 * cards, and a campaign with no fee, or a paid one, is never counted as
 * still negotiating. A paid card with neither paid_amount nor fee counts as
 * 0 toward Received, never as negotiating.
 */
export function moneyTotals(
  cards: MoneyCard[],
  now: Date = new Date()
): MoneyTotals {
  const sameMonth = (iso: string, ref: Date) => {
    const d = new Date(iso);
    return d.getMonth() === ref.getMonth() && d.getFullYear() === ref.getFullYear();
  };
  const thisMonth = cards.filter((c) => sameMonth(c.created_at, now));
  const agreedThisMonth = thisMonth
    .filter((c) => c.feeAgreed && c.fee != null)
    .reduce((s, c) => s + (c.fee ?? 0), 0);

  const expectedLaterCards = cards.filter((c) => c.fee != null && c.paidAt == null);
  const expectedSure = expectedLaterCards
    .filter((c) => c.feeAgreed)
    .reduce((s, c) => s + (c.fee ?? 0), 0);
  const negotiatingCards = expectedLaterCards.filter((c) => !c.feeAgreed);
  const expectedMaybe = negotiatingCards.reduce((s, c) => s + (c.fee ?? 0), 0);
  // what actually came in: the stored paid amount when there is one (0011),
  // the fee for campaigns marked paid before it stored amounts
  const received = cards
    .filter((c) => c.paidAt != null)
    .reduce((s, c) => s + (c.paidAmount ?? c.fee ?? 0), 0);
  return {
    agreedThisMonth,
    expectedLater: expectedSure + expectedMaybe,
    expectedSure,
    expectedMaybe,
    stillNegotiating: negotiatingCards.length,
    received,
  };
}
