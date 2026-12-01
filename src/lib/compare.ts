/**
 * Ledger comparison: a new client message is only meaningful next to the
 * terms already saved for the deal. Pure code, no I/O — the route feeds it
 * the extraction result and the saved ledger, and gets back flags that say
 * what actually changed versus what was already agreed.
 */

import type { ExtractedTerm } from "./ilmu";

/** How many earlier messages give the model context for the new message. */
export const CONTEXT_MESSAGES = 10;

export type LedgerTerm = {
  id: string;
  kind: ExtractedTerm["kind"];
  description: string;
  status: "proposed" | "agreed" | "rejected" | "unclear";
  amount: number | null;
};

export type FlagType =
  | "new_deliverable"
  | "extra_revisions"
  | "usage_rights"
  | "fee_change"
  | "fee_proposed"
  | "deadline_change"
  | "deadline_set"
  | "payment_change"
  | "payment_set"
  | "other"
  | "decision"
  | "repeat";

export type Flag = {
  type: FlagType;
  severity: "scope" | "info";
  description: string;
  quote: string;
  amount: number | null;
  previous: { description: string; amount: number | null } | null;
};

/** Lower-case and collapse spaces so "XHS video" and "xhs  video" match. */
function sameDescription(a: string, b: string): boolean {
  return a.toLowerCase().replace(/\s+/g, " ").trim() === b.toLowerCase().replace(/\s+/g, " ").trim();
}

/** The most recent agreed term of a kind — last in the ledger array wins. */
function lastAgreedOfKind(ledger: LedgerTerm[], kind: ExtractedTerm["kind"]): LedgerTerm | null {
  const agreed = ledger.filter((t) => t.kind === kind && t.status === "agreed");
  return agreed.length > 0 ? agreed[agreed.length - 1] : null;
}

/** Rule a: a term from the new client message, judged against the ledger. */
function flagNewAsk(term: ExtractedTerm, ledger: LedgerTerm[]): Flag {
  const previous = (t: LedgerTerm): Flag["previous"] => ({ description: t.description, amount: t.amount });
  const repeat: Flag = {
    type: "repeat",
    severity: "info",
    description: term.description,
    quote: term.quote,
    amount: term.amount ?? null,
    previous: null,
  };
  // first, for every kind: an ask with the same description AND the same
  // amount (both null counts) as an agreed term is a repeat, not a change
  const kindAgreed = ledger.filter((t) => t.kind === term.kind && t.status === "agreed");
  if (kindAgreed.some((t) => sameDescription(t.description, term.description) && (t.amount ?? null) === (term.amount ?? null))) {
    return repeat;
  }
  if (term.kind === "fee") {
    const fee = lastAgreedOfKind(ledger, "fee");
    if (fee && fee.amount !== null && term.amount != null && term.amount !== fee.amount) {
      return { type: "fee_change", severity: "scope", description: term.description, quote: term.quote, amount: term.amount ?? null, previous: previous(fee) };
    }
    if (fee && fee.amount !== null && term.amount != null && term.amount === fee.amount) return repeat;
    return { type: "fee_proposed", severity: "info", description: term.description, quote: term.quote, amount: term.amount ?? null, previous: null };
  }
  if (term.kind === "deadline") {
    const deadline = lastAgreedOfKind(ledger, "deadline");
    if (deadline) {
      return { type: "deadline_change", severity: "scope", description: term.description, quote: term.quote, amount: term.amount ?? null, previous: previous(deadline) };
    }
    return { type: "deadline_set", severity: "info", description: term.description, quote: term.quote, amount: term.amount ?? null, previous: null };
  }
  if (term.kind === "payment_date") {
    const payment = lastAgreedOfKind(ledger, "payment_date");
    if (payment) {
      return { type: "payment_change", severity: "scope", description: term.description, quote: term.quote, amount: term.amount ?? null, previous: previous(payment) };
    }
    return { type: "payment_set", severity: "info", description: term.description, quote: term.quote, amount: term.amount ?? null, previous: null };
  }
  if (term.kind === "deliverable") {
    return { type: "new_deliverable", severity: "scope", description: term.description, quote: term.quote, amount: term.amount ?? null, previous: null };
  }
  if (term.kind === "revisions") {
    return { type: "extra_revisions", severity: "scope", description: term.description, quote: term.quote, amount: term.amount ?? null, previous: null };
  }
  if (term.kind === "usage_rights") {
    return { type: "usage_rights", severity: "scope", description: term.description, quote: term.quote, amount: term.amount ?? null, previous: null };
  }
  // an unclear "other" ask must still be seen before she replies
  return { type: "other", severity: "scope", description: term.description, quote: term.quote, amount: term.amount ?? null, previous: null };
}

/** Rule b: the client said yes or no to an earlier term in the new message. */
function flagDecision(term: ExtractedTerm): Flag {
  return {
    type: "decision",
    severity: "info",
    description: `${term.status === "agreed" ? "Client agreed" : "Client rejected"}: ${term.description}`,
    quote: term.decisionQuote ?? term.quote,
    amount: term.amount ?? null,
    previous: null,
  };
}

/**
 * Compare the terms extracted from one window (context messages plus the new
 * message) with the deal's saved ledger. newIndex is the index of the new
 * message. Returns one flag per term worth the creator's attention.
 */
export function compareToLedger(extracted: ExtractedTerm[], newIndex: number, ledger: LedgerTerm[]): Flag[] {
  const flags: Flag[] = [];
  for (const term of extracted) {
    if (term.sourceMessageIndex === newIndex) {
      flags.push(flagNewAsk(term, ledger));
    } else if (
      term.sourceMessageIndex < newIndex &&
      term.decidedInMessageIndex === newIndex &&
      (term.status === "agreed" || term.status === "rejected")
    ) {
      flags.push(flagDecision(term));
    }
    // everything else is an old term with no decision: already in the ledger
  }
  return flags;
}

/** True when any flag is a scope change — the moment to draft a reply. */
export function scopeChanged(flags: Flag[]): boolean {
  return flags.some((f) => f.severity === "scope");
}

/** Descriptions of the new-work flags, for computeMoneyAtRisk in money.ts. */
export function rmRequests(flags: Flag[]): { description: string }[] {
  return flags
    .filter((f) => f.type === "new_deliverable" || f.type === "extra_revisions" || f.type === "usage_rights")
    .map((f) => ({ description: f.description }));
}
