import { describe, it, expect } from "vitest";
import { mergeTermTopics, packSummary, unpackSummary } from "./summary";

const none = { fee: false, deliverables: false, deadline: false, usage_rights: false, payment: false, revisions: false };

describe("mergeTermTopics", () => {
  it("a ledger term of any status marks its topic as mentioned", () => {
    expect(
      mergeTermTopics(none, [{ kind: "usage_rights" }, { kind: "payment_date" }, { kind: "other" }])
    ).toEqual({ ...none, usage_rights: true, payment: true });
  });

  it("a fee term counts only with an amount", () => {
    expect(mergeTermTopics(none, [{ kind: "fee", amount: null }])).toEqual(none);
    expect(mergeTermTopics(none, [{ kind: "fee", amount: 500 }])).toEqual({ ...none, fee: true });
  });

  it("keeps what the model already found", () => {
    expect(mergeTermTopics({ ...none, fee: true }, [])).toEqual({ ...none, fee: true });
  });
});

describe("packSummary / unpackSummary", () => {
  it("round-trips the structured summary", () => {
    const v = { summary: "A sports lottery shop wants traffic for commission.", agreed: [], open: ["No amount given yet"] };
    expect(unpackSummary(packSummary(v))).toEqual(v);
  });
  it("an older plain-text summary reads as text with empty lists", () => {
    expect(unpackSummary("Brand wants one Reel.")).toEqual({ summary: "Brand wants one Reel.", agreed: [], open: [] });
  });
});
