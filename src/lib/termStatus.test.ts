import { describe, it, expect } from "vitest";
import type { ExtractedTerm, LedgerMessage } from "./ilmu";
import { settleStatus } from "./termStatus";

/** The chat from the 1 Dec field test: a client offer, then the creator's yes. */
const thread: LedgerMessage[] = [
  { index: 0, sender: "client", body: "OK can lah, RM500 for 1 XHS video, due Fri 5 Dec" },
  { index: 1, sender: "creator", body: "ok deal" },
];

const byIndex = new Map(thread.map((m) => [m.index, m]));

function fee(overrides: Partial<ExtractedTerm> = {}): ExtractedTerm {
  return {
    kind: "fee",
    description: "RM500 for 1 XHS video",
    quote: "RM500 for 1 XHS video",
    status: "agreed",
    amount: 500,
    sourceMessageIndex: 0,
    decidedInMessageIndex: 1,
    decisionQuote: "ok deal",
    ...overrides,
  };
}

describe("settleStatus", () => {
  it("the 1 Dec case: a decision pointing at the offer message itself gives proposed", () => {
    const t = settleStatus(fee({ decidedInMessageIndex: 0, decisionQuote: "OK can lah" }), byIndex);
    expect(t.status).toBe("proposed");
    expect(t.decidedInMessageIndex).toBeNull();
    expect(t.decisionQuote).toBeNull();
  });

  it("the 1 Dec case: the creator's 'ok deal' in message 1 gives agreed", () => {
    const t = settleStatus(fee(), byIndex);
    expect(t.status).toBe("agreed");
    expect(t.decidedInMessageIndex).toBe(1);
    expect(t.decisionQuote).toBe("ok deal");
  });

  it("a yes from the same side as the offer gives proposed", () => {
    const sameSide = new Map<number, LedgerMessage>([
      [0, { index: 0, sender: "client", body: "RM500 for 1 XHS video" }],
      [1, { index: 1, sender: "client", body: "ok deal" }],
    ]);
    const t = settleStatus(fee(), sameSide);
    expect(t.status).toBe("proposed");
  });

  it("a decision quote not found in the cited message gives proposed", () => {
    const t = settleStatus(fee({ decisionQuote: "sure can" }), byIndex);
    expect(t.status).toBe("proposed");
  });

  it("a decision message not in the map gives proposed", () => {
    const t = settleStatus(fee({ decidedInMessageIndex: 5 }), byIndex);
    expect(t.status).toBe("proposed");
  });

  it("a valid later no from the other side keeps rejected", () => {
    const t = settleStatus(
      fee({ status: "rejected", decidedInMessageIndex: 1, decisionQuote: "deal" }),
      byIndex
    );
    expect(t.status).toBe("rejected");
  });

  it("an old-format agreed term becomes proposed; a proposed one stays proposed", () => {
    const old = { ...fee(), decidedInMessageIndex: undefined, decisionQuote: undefined };
    expect(settleStatus({ ...old, status: "agreed" }, byIndex).status).toBe("proposed");
    expect(settleStatus({ ...old, status: "proposed" }, byIndex).status).toBe("proposed");
  });

  it("clears the decision fields of a proposed term", () => {
    const t = settleStatus(
      fee({ status: "proposed", decidedInMessageIndex: 1, decisionQuote: "ok deal" }),
      byIndex
    );
    expect(t.decidedInMessageIndex).toBeNull();
    expect(t.decisionQuote).toBeNull();
  });

  it("never changes the other fields", () => {
    const t = settleStatus(fee(), byIndex);
    expect(t.kind).toBe("fee");
    expect(t.description).toBe("RM500 for 1 XHS video");
    expect(t.quote).toBe("RM500 for 1 XHS video");
    expect(t.amount).toBe(500);
    expect(t.sourceMessageIndex).toBe(0);
  });
});
