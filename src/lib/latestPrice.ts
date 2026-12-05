/**
 * The latest price of a deal = the current main fee plus its agreed add-ons.
 * A fee row marked addon true prices something EXTRA on top of the main fee
 * (an extra story, raw files, more photos, rush delivery), so it never
 * replaces the campaign price: "extra story RM150" agreed on top of an
 * agreed RM800 makes the latest price RM950. A pending add-on is listed but
 * not added. With no main fee at all, the agreed add-ons' sum is the total.
 */

export type LatestFeeRow = {
  id: string;
  kind: string;
  addon?: boolean | null;
  amount: number | string | null;
  description: string;
  status: string;
};

export type AddonLine = {
  termId: string;
  amount: number | null;
  description: string;
  status: string;
};

export type LatestPrice = {
  /** the current main fee row, as before (null when the deal has none) */
  main: LatestFeeRow | null;
  /** the current add-on rows, latest per add-on thing */
  addons: AddonLine[];
  /** main fee amount + agreed add-on amounts; null when nothing has an amount */
  total: number | null;
};

/**
 * Build the latest price from a deal's CURRENT fee rows (the output of
 * currentTerms: one row per current value, so each add-on line already
 * contributed its latest row). `amount` of the payload stays the main fee's
 * amount; `total` is what the card shows.
 */
export function latestPrice(currentFees: LatestFeeRow[]): LatestPrice {
  const main = currentFees.find((t) => t.addon !== true) ?? null;
  const addons: AddonLine[] = currentFees
    .filter((t) => t.addon === true)
    .map((t) => ({
      termId: t.id,
      amount: t.amount != null ? Number(t.amount) : null,
      description: t.description,
      status: t.status,
    }));
  const mainAmount = main?.amount != null ? Number(main.amount) : null;
  // agreed add-ons count toward the total; pending or rejected ones never do
  const agreedAddonSum = addons.reduce((s, a) => (a.status === "agreed" && a.amount != null ? s + a.amount : s), 0);
  const anyAgreedAddon = addons.some((a) => a.status === "agreed" && a.amount != null);
  const total =
    mainAmount != null
      ? mainAmount + agreedAddonSum
      : anyAgreedAddon
        ? agreedAddonSum
        : null;
  return { main, addons, total };
}
