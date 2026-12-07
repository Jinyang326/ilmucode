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

/**
 * One donut's slice amounts, the same maths as its box: received follows the
 * stored paid amount (a fee edited after payment must not change what came
 * in), agreed and expected follow the fee. Pure, so the donut total always
 * equals moneyTotals' figure for the same cards.
 */
export function donutAmounts(
  cards: MoneyCard[],
  metric: "received" | "agreed" | "expected"
): { id: string; amount: number }[] {
  return cards.map((c) => ({
    id: c.id,
    amount: metric === "received" ? (c.paidAmount ?? c.fee ?? 0) : (c.fee ?? 0),
  }));
}

/**
 * Read the amount box on a term card: an optional RM in any case, optional
 * spaces, thousands commas, at most 2 decimals. Blank means no amount (null);
 * anything a Malaysian creator would not mean as a price ("abc", "-50",
 * "1e3", a stray space inside the digits) is refused rather than turned into
 * NaN, which JSON would silently store as no amount.
 */
export function parseAmountInput(
  text: string
): { ok: true; amount: number | null } | { ok: false } {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, amount: null };
  const m = trimmed.match(/^RM\s*/i);
  const digits = m ? trimmed.slice(m[0].length) : trimmed;
  if (!/^\d{1,3}(,\d{3})*(\.\d{1,2})?$|^\d+(\.\d{1,2})?$/.test(digits)) return { ok: false };
  const amount = Number(digits.replace(/,/g, ""));
  return Number.isFinite(amount) ? { ok: true, amount } : { ok: false };
}

/** The few figures the Money tab shows, computed from the home page's cards. */
export type MoneyCard = {
  id: string;
  /** the campaign (client) name, for the search and the donut labels */
  client_name: string;
  /** the latest price total (main fee + agreed add-ons); null when no fee yet */
  fee: number | null;
  /** the latest price row's status is "agreed" */
  feeAgreed: boolean;
  /**
   * When the current price was agreed: the latest price's sentAt (the message
   * that named the price), as GET /api/deals/:id reports it. Null when there
   * is no price message — moneyTotals then falls back to the campaign's
   * created_at.
   */
  agreedAt?: string | null;
  /** the campaign's creation date */
  created_at: string;
  /** when the brand paid; null = not paid yet */
  paidAt: string | null;
  /** the amount recorded when it was marked paid (migration 0011); null = none */
  paidAmount?: number | null;
};

/** The Money tab's date-range presets, in the order the chips show them. */
export const MONEY_PRESETS = ["this_month", "last_month", "last3", "this_year", "all_time", "custom"] as const;
export type MoneyPreset = (typeof MONEY_PRESETS)[number];

export type MoneyRange = {
  /** inclusive first day, local midnight; null = All time (no start) */
  from: Date | null;
  /** inclusive last day, local end-of-day; null = All time (no end) */
  to: Date | null;
  preset: MoneyPreset;
};

/**
 * The date range behind a preset, as local days. Month and year arithmetic
 * goes through Date's own rollover (new Date(y, m + 1, 0) is the last day of
 * month m), so 31 Dec → Jan and leap-year February come out right.
 */
export function rangeOf(preset: MoneyPreset, now: Date = new Date()): MoneyRange {
  const y = now.getFullYear();
  const m = now.getMonth();
  const startOf = (year: number, month: number) => new Date(year, month, 1, 0, 0, 0, 0);
  const endOf = (year: number, month: number) => {
    const d = new Date(year, month + 1, 0, 23, 59, 59, 999);
    return d;
  };
  switch (preset) {
    case "this_month":
      return { from: startOf(y, m), to: endOf(y, m), preset };
    case "last_month":
      return { from: startOf(y, m - 1), to: endOf(y, m - 1), preset };
    case "last3":
      return { from: startOf(y, m - 2), to: endOf(y, m), preset };
    case "this_year":
      return { from: startOf(y, 0), to: endOf(y, 11), preset };
    case "all_time":
    case "custom":
      return { from: null, to: null, preset };
  }
}

/** The state the Money tab keeps in the URL hash, #money?range=last3&q=bloom. */
export type MoneyQuery = {
  preset: MoneyPreset;
  /** custom range days, "YYYY-MM-DD"; null unless preset === "custom" */
  from: string | null;
  to: string | null;
  /** campaign-name search; "" = no filter */
  q: string;
};

export const DEFAULT_MONEY_QUERY: MoneyQuery = { preset: "this_month", from: null, to: null, q: "" };

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Read the Money tab's selection out of a URL hash. Any bad value falls back
 * to This month with no search — a shared link with a typo can never break
 * the page, and a custom range whose To is before its From falls back too.
 */
export function parseMoneyHash(hash: string): MoneyQuery {
  const hashPart = hash.startsWith("#") ? hash.slice(1) : hash;
  // the tab marker ("money") may be followed by query params, "#money?…"
  const queryPart = hashPart.split("?")[1] ?? "";
  if (queryPart === "") return { ...DEFAULT_MONEY_QUERY };
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(queryPart);
  } catch {
    return { ...DEFAULT_MONEY_QUERY };
  }
  const preset = params.get("range") as MoneyPreset | null;
  const out: MoneyQuery = { ...DEFAULT_MONEY_QUERY, q: params.get("q") ?? "" };
  if (preset && (MONEY_PRESETS as readonly string[]).includes(preset)) {
    out.preset = preset;
  }
  if (preset === "custom") {
    const from = params.get("from");
    const to = params.get("to");
    const fromDay = from != null && DAY.test(from) ? new Date(`${from}T00:00:00`) : null;
    const toDay = to != null && DAY.test(to) ? new Date(`${to}T23:59:59.999`) : null;
    const validFrom = fromDay != null && !Number.isNaN(fromDay.getTime());
    const validTo = toDay != null && !Number.isNaN(toDay.getTime());
    // at least one usable day, and From never after To — anything else is not a
    // range worth sharing, so it lands on This month like any other bad value
    if (validFrom || validTo) {
      if (validFrom && validTo && (fromDay as Date).getTime() > (toDay as Date).getTime()) {
        out.preset = "this_month";
      } else {
        out.preset = "custom";
        out.from = validFrom ? from : null;
        out.to = validTo ? to : null;
      }
    } else {
      out.preset = "this_month";
    }
  }
  return out;
}

export type MoneyTotals = {
  /** agreed fee of the campaigns agreed in the selected range */
  agreed: number;
  /** fees waiting to come in: agreed not paid (sure) + still negotiating (maybe) */
  expectedLater: number;
  /** the "sure" part of Expected later */
  expectedSure: number;
  /** the "maybe" part of Expected later: fee set, not agreed, not paid */
  expectedMaybe: number;
  /** the campaigns behind expectedMaybe — the "still negotiating" count */
  stillNegotiating: number;
  /** what the brand actually paid inside the selected range (paid_amount ?? fee) */
  received: number;
  /** the cards behind the Received donut (paid in the range) */
  receivedCards: MoneyCard[];
  /** the cards behind the Agreed donut (agreed in the range) */
  agreedCards: MoneyCard[];
  /** the cards behind the Expected-later donut (not paid, fee set) */
  expectedLaterCards: MoneyCard[];
};

export type MoneyScope = {
  /** the range's inclusive local bounds; null = unbounded (All time) */
  from: Date | null;
  to: Date | null;
  /** campaign-name filter, case-insensitive substring; "" = all */
  query?: string;
  /** the "today" the range was resolved against; reserved for callers that pass it */
  now?: Date;
};

/**
 * The Money tab's maths, in one pure function so the numbers can never
 * disagree: "Still negotiating" and its RM figure come from the exact same
 * cards, and a campaign with no fee, or a paid one, is never counted as
 * still negotiating. A paid card with neither paid_amount nor fee counts as
 * 0 toward Received, never as negotiating.
 *
 * Received counts payments made inside the range; Agreed counts campaigns
 * whose current price is agreed and whose agreed date (the latest price's
 * sentAt, falling back to the campaign's creation) falls inside it. Expected
 * later is money still to come — it ignores the dates entirely and follows
 * only the search. Every list and figure here is narrowed by the search.
 */
export function moneyTotals(cards: MoneyCard[], scope: MoneyScope): MoneyTotals {
  const { from, to, query } = scope;
  const inRange = (iso: string) => {
    const t = new Date(iso).getTime();
    return (from == null || t >= from.getTime()) && (to == null || t <= to.getTime());
  };
  const search = (query ?? "").trim().toLowerCase();
  const scoped = search === "" ? cards : cards.filter((c) => c.client_name.toLowerCase().includes(search));

  // what actually came in inside the range: the stored paid amount when there
  // is one (0011), the fee for campaigns marked paid before it stored amounts
  const receivedCards = scoped.filter((c) => c.paidAt != null && inRange(c.paidAt));
  const received = receivedCards.reduce((s, c) => s + (c.paidAmount ?? c.fee ?? 0), 0);

  const agreedCards = scoped.filter(
    (c) => c.feeAgreed && c.fee != null && inRange(c.agreedAt ?? c.created_at)
  );
  const agreed = agreedCards.reduce((s, c) => s + (c.fee ?? 0), 0);

  // money still to come does NOT depend on the range — only the search narrows it
  const expectedLaterCards = scoped.filter((c) => c.fee != null && c.paidAt == null);
  const expectedSure = expectedLaterCards
    .filter((c) => c.feeAgreed)
    .reduce((s, c) => s + (c.fee ?? 0), 0);
  const negotiatingCards = expectedLaterCards.filter((c) => !c.feeAgreed);
  const expectedMaybe = negotiatingCards.reduce((s, c) => s + (c.fee ?? 0), 0);
  return {
    agreed,
    received,
    expectedLater: expectedSure + expectedMaybe,
    expectedSure,
    expectedMaybe,
    stillNegotiating: negotiatingCards.length,
    receivedCards,
    agreedCards,
    expectedLaterCards,
  };
}
