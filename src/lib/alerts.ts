/**
 * Open-ask alerts: a new brand message that arrives through any channel
 * (paste import, WhatsApp/Kapso, Instagram, WeChat) is filed and its terms
 * extracted, but nothing warns her. These alerts are computed on read from
 * the ledger — no new table, no migration: a term whose SOURCE MESSAGE is
 * from the client and that is still open, judged against the current agreed
 * ledger, priced with the rate card. An alert hides once the term is settled
 * (agreed, rejected or edited by her) or once an outcome was logged for its
 * flag kind after the term was created. The same rows-to-alerts function
 * feeds the deal page banner and the home page badge, so the two can never
 * disagree.
 */

import { computeMoneyAtRisk, type RateCardEntry } from "./money";
import { currentTerms } from "./currentTerms";
import { sameThing } from "./termDedupe";

export type OpenAlert = {
  termId: string;
  flag: "new_deliverable" | "extra_revisions" | "usage_rights" | "fee_change" | "deadline_change" | "payment_change";
  description: string;
  amount: number | null;
  previous: { description: string; amount: number | null } | null;
};

/** A terms row as both routes load it (the messages join is the source message). */
export type TermRow = {
  id: string;
  deal_id: string;
  kind: string;
  description: string;
  status: string;
  amount: number | null;
  created_at: string;
  updated_at: string;
  /** the embedded source-message row (PostgREST returns it as an array) */
  messages: { sender: string; sent_at: string }[] | { sender: string; sent_at: string } | null;
};

/** The source message of a term row, whatever shape PostgREST returned. */
function sourceMessage(t: { messages: TermRow["messages"] }): { sender: string; sent_at: string } | null {
  if (!t.messages) return null;
  return Array.isArray(t.messages) ? (t.messages[0] ?? null) : t.messages;
}

type AgreedTerm = { id: string; kind: string; description: string; status: string; amount: number | null };

/** Kinds whose open asks carry a scope-change flag unconditionally. */
const SCOPE_FLAG_BY_KIND: Record<string, OpenAlert["flag"]> = {
  deliverable: "new_deliverable",
  revisions: "extra_revisions",
  usage_rights: "usage_rights",
};

/** The most recent agreed term of a kind — last in the ledger array wins. */
function lastAgreedOfKind(ledger: AgreedTerm[], kind: string): AgreedTerm | null {
  const agreed = ledger.filter((t) => t.kind === kind && t.status === "agreed");
  return agreed.length > 0 ? agreed[agreed.length - 1] : null;
}

/**
 * Pure core: for the client's still-open terms (status proposed/unclear AND
 * the source message is from the client — her own asks in a synced chat are
 * records, not alerts), compare each against the current agreed ledger and
 * price it with the rate card. A deadline or payment_date ask only flags
 * against the agreed row of the SAME thing (sameThing, as in currentTerms):
 * a draft-deadline ask next to an agreed posting date is not a change.
 */
export function computeOpenAlerts(
  terms: Omit<TermRow, "deal_id">[],
  ledger: AgreedTerm[],
  rateCard: RateCardEntry[]
): OpenAlert[] {
  const open = terms.filter(
    (t) => (t.status === "proposed" || t.status === "unclear") && sourceMessage(t)?.sender === "client"
  );
  const risk = computeMoneyAtRisk(open.map((t) => ({ description: t.description })), rateCard);
  const byDescription = new Map(risk.changes.map((c) => [c.description, c]));
  return open.flatMap((t) => {
    let flag: OpenAlert["flag"] | null = null;
    let previous: OpenAlert["previous"] = null;
    if (SCOPE_FLAG_BY_KIND[t.kind]) {
      flag = SCOPE_FLAG_BY_KIND[t.kind];
    } else if (t.kind === "fee") {
      // a deal usually has ONE fee: any agreed fee is the value on the table
      const fee = lastAgreedOfKind(ledger, "fee");
      if (fee && fee.amount !== null && t.amount != null && t.amount !== fee.amount) {
        flag = "fee_change";
        previous = { description: fee.description, amount: fee.amount };
      }
    } else if (t.kind === "deadline" || t.kind === "payment_date") {
      // several different deadlines are normal: only the agreed row of the
      // same thing makes a new ask a change; otherwise there is nothing to
      // compare against and no alert
      const agreed = ledger.filter(
        (l) => l.kind === t.kind && l.status === "agreed" && sameThing(l.description, t.description)
      );
      if (agreed.length > 0) {
        flag = t.kind === "deadline" ? "deadline_change" : "payment_change";
        const prev = agreed[agreed.length - 1];
        previous = { description: prev.description, amount: prev.amount };
      }
    }
    if (!flag) return [];
    const priced = byDescription.get(t.description);
    return [
      {
        termId: t.id,
        flag,
        description: t.description,
        amount: priced && priced.matchedItem ? priced.amount : t.amount,
        previous,
      },
    ];
  });
}

/**
 * Hide an alert once that term is agreed/rejected, or once an outcome was
 * logged for it (same flag kind) after the term was created. An edit by her
 * counts too: any term whose updated_at is newer than its created_at has
 * been touched, so its ask is being handled.
 */
export function hideAlerts(
  alerts: OpenAlert[],
  inputs: {
    termStatuses: Map<string, string>;
    termEdits: Map<string, boolean>;
    termCreatedAt: Map<string, number>;
    outcomes: { flag_kind: string; created_at: string }[];
  }
): OpenAlert[] {
  return alerts.filter((a) => {
    const status = inputs.termStatuses.get(a.termId);
    if (status !== "proposed" && status !== "unclear") return false; // settled
    if (inputs.termEdits.get(a.termId)) return false; // she edited it
    const termCreatedAt = inputs.termCreatedAt.get(a.termId) ?? 0;
    return !inputs.outcomes.some(
      (o) => o.flag_kind === a.flag && Date.parse(o.created_at) > termCreatedAt
    );
  });
}

/**
 * One deal's open alerts from its loaded rows (terms with the messages join,
 * its rate card, its outcome log). Both /api/deals/[id] (the banner) and
 * /api/deals (the badge counts) run exactly this, so the two views always
 * agree.
 */
export function alertsForRows(
  terms: TermRow[],
  rateCard: RateCardEntry[],
  outcomes: { flag_kind: string; created_at: string }[]
): OpenAlert[] {
  if (terms.length === 0) return [];
  const timeOf = (t: TermRow) => {
    const m = sourceMessage(t);
    return m ? Date.parse(m.sent_at) : Date.parse(t.created_at);
  };
  // the ledger the asks are judged against: the CURRENT agreed rows
  const grouped = currentTerms(terms, timeOf);
  const ledger: AgreedTerm[] = grouped.current
    .filter((t) => t.status === "agreed")
    .map((t) => ({ id: t.id, kind: t.kind, description: t.description, status: t.status, amount: t.amount }));
  const alerts = computeOpenAlerts(terms, ledger, rateCard);
  return hideAlerts(alerts, {
    termStatuses: new Map(terms.map((t) => [t.id, t.status])),
    termEdits: new Map(terms.map((t) => [t.id, Date.parse(t.updated_at) > Date.parse(t.created_at)])),
    termCreatedAt: new Map(terms.map((t) => [t.id, Date.parse(t.created_at)])),
    outcomes,
  });
}

/**
 * Badge counts for the home page: the same alertsForRows per deal, over rows
 * for all her deals loaded in a fixed number of queries (terms, rate cards,
 * outcomes) — never one query per deal.
 */
export function countAlertsPerDeal(
  terms: TermRow[],
  rateCards: { deal_id: string; item: string; amount: string | number }[],
  outcomes: { deal_id: string; flag_kind: string; created_at: string }[]
): Record<string, number> {
  const byDeal = new Map<string, TermRow[]>();
  for (const t of terms) {
    const list = byDeal.get(t.deal_id) ?? [];
    list.push(t);
    byDeal.set(t.deal_id, list);
  }
  const counts: Record<string, number> = {};
  for (const [dealId, rows] of byDeal) {
    const card = rateCards
      .filter((c) => c.deal_id === dealId)
      .map((c) => ({ item: c.item, amount: Number(c.amount) }));
    const outs = outcomes
      .filter((o) => o.deal_id === dealId)
      .map((o) => ({ flag_kind: o.flag_kind, created_at: o.created_at }));
    counts[dealId] = alertsForRows(rows, card, outs).length;
  }
  return counts;
}
