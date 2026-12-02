import { describe, it, expect } from "vitest";
import type { ExtractedTerm } from "./ilmu";
import { compareToLedger, scopeChanged, rmRequests, CONTEXT_MESSAGES, type LedgerTerm } from "./compare";

const newIndex = CONTEXT_MESSAGES;

function term(overrides: Partial<ExtractedTerm> = {}): ExtractedTerm {
  return {
    kind: "deliverable",
    description: "one Douyin video",
    quote: "can add one Douyin video",
    status: "proposed",
    amount: null,
    sourceMessageIndex: newIndex,
    decidedInMessageIndex: null,
    decisionQuote: null,
    ...overrides,
  };
}

function ledgerTerm(overrides: Partial<LedgerTerm> = {}): LedgerTerm {
  return {
    id: "t-1",
    kind: "deliverable",
    description: "one XHS video",
    status: "agreed",
    amount: 500,
    ...overrides,
  };
}

/** The saved ledger of the 1 Dec demo deal: one agreed XHS video at RM500. */
const demoLedger: LedgerTerm[] = [
  ledgerTerm({ id: "t-1", kind: "deliverable", description: "one XHS video", amount: null }),
  ledgerTerm({ id: "t-2", kind: "fee", description: "RM500 for 1 XHS video", amount: 500 }),
];

describe("compareToLedger — new asks", () => {
  it("a new deliverable is a scope change", () => {
    const flags = compareToLedger([term()], newIndex, demoLedger);
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ type: "new_deliverable", severity: "scope", amount: null });
    expect(flags[0].previous).toBeNull();
  });

  it("extra revisions are a scope change", () => {
    const flags = compareToLedger([term({ kind: "revisions", description: "two more revision rounds", quote: "two more revision rounds" })], newIndex, demoLedger);
    expect(flags[0]).toMatchObject({ type: "extra_revisions", severity: "scope" });
  });

  it("usage rights are a scope change", () => {
    const flags = compareToLedger([term({ kind: "usage_rights", description: "paid ads usage for 6 months", quote: "paid ads usage" })], newIndex, demoLedger);
    expect(flags[0]).toMatchObject({ type: "usage_rights", severity: "scope" });
  });

  it("an unclear other ask is still scope — she must see it before replying", () => {
    const flags = compareToLedger([term({ kind: "other", description: "something about the raw files", quote: "the raw files" })], newIndex, demoLedger);
    expect(flags[0]).toMatchObject({ type: "other", severity: "scope" });
  });

  it("a fee change against an agreed RM500 fee with a new RM650 fee", () => {
    const flags = compareToLedger(
      [term({ kind: "fee", description: "RM650 for 1 XHS video", quote: "RM650", amount: 650 })],
      newIndex,
      demoLedger
    );
    expect(flags[0]).toMatchObject({ type: "fee_change", severity: "scope", amount: 650 });
    expect(flags[0].previous).toEqual({ description: "RM500 for 1 XHS video", amount: 500 });
  });

  it("the same fee again is a repeat, not a change", () => {
    const flags = compareToLedger(
      [term({ kind: "fee", description: "RM500 for 1 XHS video", quote: "RM500", amount: 500 })],
      newIndex,
      demoLedger
    );
    expect(flags[0]).toMatchObject({ type: "repeat", severity: "info" });
  });

  it("a fee with no agreed fee in the ledger is only proposed", () => {
    const flags = compareToLedger(
      [term({ kind: "fee", description: "RM650 for 1 XHS video", quote: "RM650", amount: 650 })],
      newIndex,
      [ledgerTerm({ id: "t-1", kind: "deliverable" })]
    );
    expect(flags[0]).toMatchObject({ type: "fee_proposed", severity: "info", amount: 650 });
  });

  it("a deadline change against an agreed deadline keeps the previous one", () => {
    const ledger = [ledgerTerm({ id: "t-3", kind: "deadline", description: "due Friday 5 Dec", amount: null })];
    const flags = compareToLedger(
      [term({ kind: "deadline", description: "due Thursday 3 Dec", quote: "Thursday can?" })],
      newIndex,
      ledger
    );
    expect(flags[0]).toMatchObject({ type: "deadline_change", severity: "scope" });
    expect(flags[0].previous).toEqual({ description: "due Friday 5 Dec", amount: null });
  });

  it("a deadline with none agreed is only set", () => {
    const flags = compareToLedger(
      [term({ kind: "deadline", description: "due Thursday 3 Dec", quote: "Thursday can?" })],
      newIndex,
      demoLedger
    );
    expect(flags[0]).toMatchObject({ type: "deadline_set", severity: "info" });
  });

  it("a repeat of an agreed deliverable is info, not scope", () => {
    const flags = compareToLedger(
      [term({ kind: "deliverable", description: "One XHS  Video", quote: "the same XHS video", amount: 650 })],
      newIndex,
      [ledgerTerm({ id: "t-1", kind: "deliverable", description: "one XHS video", amount: 650 })]
    );
    expect(flags[0]).toMatchObject({ type: "repeat", severity: "info" });
  });

  it("the same deliverable description with a different amount is not a repeat", () => {
    const flags = compareToLedger(
      [term({ kind: "deliverable", description: "one XHS video", quote: "one XHS video", amount: 800 })],
      newIndex,
      [ledgerTerm({ id: "t-1", kind: "deliverable", description: "one XHS video", amount: 650 })]
    );
    expect(flags[0]).toMatchObject({ type: "new_deliverable", severity: "scope" });
  });

  it("restating an agreed deadline with the same words is a repeat, not a change", () => {
    const ledger = [ledgerTerm({ id: "t-3", kind: "deadline", description: "due Friday 5 Dec", amount: null })];
    const flags = compareToLedger(
      [term({ kind: "deadline", description: "Due  Friday 5 Dec", quote: "due Friday 5 Dec" })],
      newIndex,
      ledger
    );
    expect(flags[0]).toMatchObject({ type: "repeat", severity: "info" });
  });

  it("an agreed deadline with different words is a deadline change", () => {
    const ledger = [ledgerTerm({ id: "t-3", kind: "deadline", description: "due Friday 5 Dec", amount: null })];
    const flags = compareToLedger(
      [term({ kind: "deadline", description: "due Thursday 3 Dec", quote: "Thursday can?" })],
      newIndex,
      ledger
    );
    expect(flags[0]).toMatchObject({ type: "deadline_change", severity: "scope" });
  });

  it("compares with the most recent agreed term of a kind", () => {
    const ledger = [
      ledgerTerm({ id: "t-1", kind: "fee", description: "first agreed fee", amount: 300 }),
      ledgerTerm({ id: "t-2", kind: "fee", description: "RM500 for 1 XHS video", amount: 500 }),
    ];
    const flags = compareToLedger(
      [term({ kind: "fee", description: "RM650 for 1 XHS video", quote: "RM650", amount: 650 })],
      newIndex,
      ledger
    );
    expect(flags[0].previous).toEqual({ description: "RM500 for 1 XHS video", amount: 500 });
  });
});

describe("compareToLedger — decisions and old terms", () => {
  it("a client yes in the new message to an earlier proposed term is a decision", () => {
    const flags = compareToLedger(
      [term({ kind: "revisions", description: "two more revision rounds", quote: "two more revision rounds", sourceMessageIndex: 3, status: "agreed", decidedInMessageIndex: newIndex, decisionQuote: "ok can, do the revisions" })],
      newIndex,
      demoLedger
    );
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({
      type: "decision",
      severity: "info",
      description: "Client agreed: two more revision rounds",
      quote: "ok can, do the revisions",
    });
  });

  it("a client no in the new message is a rejected decision", () => {
    const flags = compareToLedger(
      [term({ kind: "revisions", description: "two more revision rounds", quote: "two more revision rounds", sourceMessageIndex: 3, status: "rejected", decidedInMessageIndex: newIndex, decisionQuote: "no need lah" })],
      newIndex,
      demoLedger
    );
    expect(flags[0].description).toBe("Client rejected: two more revision rounds");
    expect(flags[0].quote).toBe("no need lah");
  });

  it("a term from an older message with no decision is ignored", () => {
    const flags = compareToLedger(
      [term({ sourceMessageIndex: 2 }), term({ sourceMessageIndex: 3, decidedInMessageIndex: 4 })],
      newIndex,
      demoLedger
    );
    expect(flags).toHaveLength(0);
  });

  it("a decision in a message other than the new one is ignored", () => {
    const flags = compareToLedger(
      [term({ sourceMessageIndex: 2, status: "agreed", decidedInMessageIndex: 4, decisionQuote: "ok" })],
      newIndex,
      demoLedger
    );
    expect(flags).toHaveLength(0);
  });
});

describe("scopeChanged and rmRequests", () => {
  it("is true only when a flag is scope", () => {
    expect(scopeChanged([{ type: "repeat", severity: "info", description: "", quote: "", amount: null, previous: null }])).toBe(false);
    expect(scopeChanged([{ type: "new_deliverable", severity: "scope", description: "", quote: "", amount: null, previous: null }])).toBe(true);
  });

  it("collects only the new-work flags for money at risk", () => {
    const flags = compareToLedger(
      [
        term({ kind: "deliverable", description: "one Douyin video", quote: "can add one Douyin video" }),
        term({ kind: "usage_rights", description: "paid ads usage", quote: "paid ads usage" }),
        term({ kind: "fee", description: "RM650 for 1 XHS video", quote: "RM650", amount: 650 }),
        term({ kind: "revisions", description: "one more revision", quote: "one more revision" }),
      ],
      newIndex,
      demoLedger
    );
    expect(rmRequests(flags).map((r) => r.description)).toEqual([
      "one Douyin video",
      "paid ads usage",
      "one more revision",
    ]);
  });
});
