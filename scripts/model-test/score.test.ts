/**
 * Pure (no network) unit test for scoreRun's check types: the arrays in
 * cases/expected.json are scored against hand-written terms, so the scoring
 * itself stays correct without calling the paid API. Runs under
 * vitest.modeltest.config.ts (`npm run model-test`), never under `npm test`.
 */
import { describe, it, expect } from "vitest";
import { scoreRun, type ScoreTerm } from "./score";

/** The shape one extracted term has in a run; descriptions here are made up. */
const term = (t: Partial<ScoreTerm>): ScoreTerm => ({
  kind: "fee",
  description: "",
  status: "proposed",
  amount: null,
  quote: "",
  sourceMessageIndex: 0,
  decidedInMessageIndex: null,
  ...t,
});

describe("scoreRun check types", () => {
  it("current / has / mustNot match kind, amount, status and contains on description or quote", () => {
    const terms = [
      term({ kind: "fee", amount: 300, status: "agreed", sourceMessageIndex: 1 }),
      term({ kind: "deliverable", description: "1 reel", status: "agreed", sourceMessageIndex: 2 }),
      term({ kind: "deadline", description: "post by 15 Dec", status: "agreed", sourceMessageIndex: 3 }),
    ];
    // contains hits the quote, not the description
    const reelByQuote = term({ kind: "deliverable", description: "video", quote: "1 reel" });
    const all = [...terms, reelByQuote];

    const ok = scoreRun(all, {
      current: [{ kind: "fee", amount: 300, status: "agreed" }],
      has: [
        { kind: "deliverable", contains: ["reel"] },
        { kind: "deadline", contains: ["15 dec"], status: "agreed" },
      ],
      mustNot: [{ kind: "fee", amount: 500, status: "agreed" }],
    });
    expect(ok).toEqual({ score: "4/4", failed: [] });

    const miss = scoreRun(terms, {
      current: [{ kind: "fee", amount: 300, status: "agreed" }],
      has: [{ kind: "deliverable", contains: ["reel"] }],
      mustNot: [{ kind: "fee", amount: 300, status: "agreed" }],
    });
    expect(miss.score).toBe("2/3");
    expect(miss.failed).toEqual(["mustNot/fee"]);
  });

  it("current is the latest row of the line (currentTerms), so an earlier row is not current", () => {
    const terms = [
      term({ amount: 300, status: "rejected", sourceMessageIndex: 0 }),
      term({ amount: 450, status: "agreed", sourceMessageIndex: 1 }),
    ];
    const ok = scoreRun(terms, { current: [{ kind: "fee", amount: 450, status: "agreed" }] });
    expect(ok).toEqual({ score: "1/1", failed: [] });

    const miss = scoreRun(terms, { current: [{ kind: "fee", amount: 300 }] });
    expect(miss).toEqual({ score: "0/1", failed: ["current/fee"] });
  });

  it("currentNot fails only when a matching row IS current", () => {
    const terms = [
      term({ kind: "deadline", description: "post by 12 Dec", sourceMessageIndex: 0 }),
      term({ kind: "deadline", description: "push posting to 15 Dec", sourceMessageIndex: 5 }),
    ];
    // 12 Dec and 15 Dec are one posting line: only 15 Dec stays current
    expect(scoreRun(terms, { currentNot: [{ kind: "deadline", contains: ["12 dec"] }] })).toEqual({
      score: "1/1",
      failed: [],
    });
    expect(scoreRun(terms, { currentNot: [{ kind: "deadline", contains: ["15 dec"] }] })).toEqual({
      score: "0/1",
      failed: ["currentNot/deadline"],
    });
  });

  it("maxTerms and maxAgreed cap how many rows may exist (or be agreed)", () => {
    const terms = [
      term({ kind: "deliverable", status: "agreed", sourceMessageIndex: 0 }),
      term({ kind: "fee", amount: 100, status: "proposed", sourceMessageIndex: 1 }),
    ];
    expect(scoreRun(terms, { maxTerms: 2, maxAgreed: 1 })).toEqual({ score: "2/2", failed: [] });
    expect(scoreRun(terms, { maxTerms: 1, maxAgreed: 0 })).toEqual({ score: "0/2", failed: ["maxTerms", "maxAgreed"] });
  });

  it("latestPrice is the current main fee plus its agreed add-ons, as the card shows", () => {
    // one fee line: the current row is the latest, RM950
    const addOn = [
      term({ amount: 800, status: "agreed", sourceMessageIndex: 0 }),
      term({ amount: 950, status: "agreed", sourceMessageIndex: 1 }),
    ];
    expect(scoreRun(addOn, { latestPrice: { amount: 950 } })).toEqual({ score: "1/1", failed: [] });

    expect(scoreRun(addOn, { latestPrice: { amount: 800 } })).toEqual({
      score: "0/1",
      failed: ["latestPrice"],
    });

    // no fee row at all
    expect(scoreRun([term({ kind: "deliverable" })], { latestPrice: { amount: 100 } })).toEqual({
      score: "0/1",
      failed: ["latestPrice"],
    });
  });

  it("a main fee of 800 agreed plus an agreed add-on of 150 scores a latest price of 950", () => {
    // case02: the card shows total = main fee + agreed add-ons, so the
    // harness must score 950, not the first current fee row's 800
    const withAddon = [
      term({ amount: 800, status: "agreed", sourceMessageIndex: 1 }),
      term({ amount: 150, status: "agreed", addon: true, sourceMessageIndex: 3 }),
    ];
    expect(scoreRun(withAddon, { latestPrice: { amount: 950 } })).toEqual({ score: "1/1", failed: [] });
    expect(scoreRun(withAddon, { latestPrice: { amount: 800 } })).toEqual({
      score: "0/1",
      failed: ["latestPrice"],
    });
  });

  it("without the addon flag the same rows score 800, never 950", () => {
    // the harness dropped addon when copying terms (modelTest.test.ts mapped
    // fields one by one): both rows landed on the main fee line and 950 was
    // unreachable — this is the shape that used to fail case02
    const noAddon = [
      term({ amount: 800, status: "agreed", sourceMessageIndex: 1 }),
      term({ amount: 150, status: "agreed", sourceMessageIndex: 3 }),
    ];
    expect(scoreRun(noAddon, { latestPrice: { amount: 950 } })).toEqual({
      score: "0/1",
      failed: ["latestPrice"],
    });
  });

  it("a pending add-on is not added to the latest price", () => {
    const pending = [
      term({ amount: 800, status: "agreed", sourceMessageIndex: 1 }),
      term({ amount: 150, status: "proposed", addon: true, sourceMessageIndex: 3 }),
    ];
    expect(scoreRun(pending, { latestPrice: { amount: 800 } })).toEqual({ score: "1/1", failed: [] });
  });

  it("failed checks carry the row's gap label, never message text", () => {
    const miss = scoreRun([], { has: [{ kind: "fee", gap: "1" }], latestPrice: { gap: "later reply" } });
    expect(miss.failed).toEqual(["has/fee (gap 1)", "latestPrice (gap later reply)"]);
  });

  it("an empty entry scores n/a and an entry with no checks is not a failure", () => {
    expect(scoreRun([], {})).toEqual({ score: "n/a", failed: [] });
  });
});
