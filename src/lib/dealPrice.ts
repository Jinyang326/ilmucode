/**
 * The shared price computation behind GET /api/deals/:id (the "Latest price"
 * card) and POST /api/deals/:id/paid: currentTerms first (one negotiation
 * line per current value, ordered by the message each row came from), then
 * latestPrice over the CURRENT fee rows. Both routes must agree on what
 * "the deal's price" is — the paid route stores this number, the GET route
 * shows it.
 */

import { currentTerms, type CurrentTerms } from "./currentTerms";
import { latestPrice, type LatestPrice } from "./latestPrice";

/** a terms row the way both routes read it (messages joined for the line order) */
export type PriceTermRow = {
  id: string;
  kind: string;
  description: string;
  amount: number | string | null;
  status: string;
  addon?: boolean | null;
  created_at: string;
  messages?: { sent_at: string } | null;
};

/**
 * currentTerms + latestPrice over a deal's term rows: the grouped current
 * rows (with their history, for the ledger screen) and the latest price.
 */
export function priceOfTerms<T extends PriceTermRow>(
  rows: T[]
): { grouped: CurrentTerms<T & { sentAt: number }>; price: LatestPrice } {
  const withTime = rows.map((t) => ({
    ...t,
    sentAt: t.messages ? Date.parse(t.messages.sent_at) : Date.parse(t.created_at),
  }));
  const grouped = currentTerms(withTime, (t) => t.sentAt);
  const currentFees = grouped.current.filter((t) => t.kind === "fee");
  const price = latestPrice(
    currentFees.map((t) => ({
      id: t.id,
      kind: t.kind,
      addon: t.addon,
      amount: t.amount,
      description: t.description,
      status: t.status,
    }))
  );
  return { grouped, price };
}

/**
 * The amount "Mark as paid" records: the latest price total (main fee plus
 * agreed add-ons), or the main fee amount when there are no add-ons; null
 * when nothing has an amount.
 */
export function paidAmountOf(price: LatestPrice): number | null {
  if (price.total != null) return price.total;
  return price.main?.amount != null ? Number(price.main.amount) : null;
}
