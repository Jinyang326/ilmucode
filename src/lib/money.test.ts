import { describe, it, expect } from "vitest";
import {
  matchRateItem,
  computeMoneyAtRisk,
  computeRmProtected,
  formatRM,
} from "./money";

const card = [
  { item: "XHS video", amount: 500 },
  { item: "Douyin video", amount: 650 },
  { item: "raw files", amount: 200 },
];

describe("matchRateItem", () => {
  it("matches a Douyin video request", () => {
    expect(matchRateItem("Can add one Douyin video?", card)?.item).toBe("Douyin video");
  });

  it("matches regardless of extra words", () => {
    expect(matchRateItem("please send me the raw files also", card)?.item).toBe("raw files");
  });

  it("returns null when nothing matches", () => {
    expect(matchRateItem("can we move the shoot to Penang", card)).toBeNull();
  });
});

describe("computeMoneyAtRisk", () => {
  it("sums matched requests", () => {
    const r = computeMoneyAtRisk(
      [{ description: "Can add one Douyin video?" }, { description: "raw files too please" }],
      card
    );
    expect(r.total).toBe(850);
    expect(r.changes[0]).toMatchObject({ matchedItem: "Douyin video", amount: 650 });
  });

  it("counts unmatched requests as RM0, not a guess", () => {
    const r = computeMoneyAtRisk([{ description: "move deadline earlier" }], card);
    expect(r.total).toBe(0);
    expect(r.changes[0].matchedItem).toBeNull();
  });
});

describe("computeRmProtected", () => {
  it("sums flags the user acted on, excluding accepted ones", () => {
    const r = computeRmProtected([
      { amountAtRisk: 650, outcome: "pushed_back", actedOn: true },
      { amountAtRisk: 500, outcome: "re_priced", actedOn: true },
      { amountAtRisk: 650, outcome: "accepted", actedOn: true },
      { amountAtRisk: 650, outcome: "pushed_back", actedOn: false },
    ]);
    expect(r).toBe(1150);
  });

  it("is zero when nothing was acted on", () => {
    expect(computeRmProtected([{ amountAtRisk: 650, outcome: "pushed_back", actedOn: false }])).toBe(0);
  });
});

describe("formatRM", () => {
  it("formats integers and thousands", () => {
    expect(formatRM(650)).toBe("RM650");
    expect(formatRM(1240)).toBe("RM1,240");
    expect(formatRM(1240.5)).toBe("RM1,240.50");
  });
});
