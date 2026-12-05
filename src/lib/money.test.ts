import { describe, it, expect } from "vitest";
import {
  matchRateItem,
  computeMoneyAtRisk,
  formatRM,
  moneyTotals,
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

describe("formatRM", () => {
  it("formats integers and thousands", () => {
    expect(formatRM(650)).toBe("RM650");
    expect(formatRM(1240)).toBe("RM1,240");
    expect(formatRM(1240.5)).toBe("RM1,240.50");
  });
});

describe("moneyTotals", () => {
  const now = new Date("2026-12-05T12:00:00");
  const dec = (n: number) => `2026-12-${String(n).padStart(2, "0")}T10:00:00`;
  const nov = (n: number) => `2026-11-${String(n).padStart(2, "0")}T10:00:00`;

  it("a pending fee is Still negotiating and Expected later; an agreed one is Agreed this month", () => {
    const r = moneyTotals(
      [
        { id: "a", fee: 300, feeAgreed: false, created_at: dec(1), paidAt: null },
        { id: "b", fee: 450, feeAgreed: true, created_at: dec(2), paidAt: null },
      ],
      now
    );
    expect(r).toEqual({
      agreedThisMonth: 450,
      expectedLater: 750,
      expectedSure: 450,
      expectedMaybe: 300,
      stillNegotiating: 1,
      received: 0,
    });
  });

  it("a campaign with no fee is never still negotiating — it is not in Expected later either", () => {
    const r = moneyTotals([{ id: "a", fee: null, feeAgreed: false, created_at: dec(1), paidAt: null }], now);
    expect(r.stillNegotiating).toBe(0);
    expect(r.expectedLater).toBe(0);
    expect(r.expectedMaybe).toBe(0);
  });

  it("a paid campaign is out of Expected later and not still negotiating", () => {
    const r = moneyTotals(
      [
        { id: "a", fee: 600, feeAgreed: true, created_at: dec(1), paidAt: dec(3) },
        { id: "b", fee: 300, feeAgreed: false, created_at: dec(2), paidAt: null },
      ],
      now
    );
    expect(r.stillNegotiating).toBe(1); // only b
    expect(r.expectedLater).toBe(300); // b's fee; a is paid
  });

  it("Received uses paid_amount, falling back to the fee when there is none", () => {
    const r = moneyTotals(
      [
        // paid after 0011: the stored amount wins, even if the fee moved since
        { id: "a", fee: 700, feeAgreed: true, created_at: dec(1), paidAt: dec(3), paidAmount: 600 },
        // paid before 0011: no stored amount, the fee is the best figure
        { id: "b", fee: 300, feeAgreed: true, created_at: dec(2), paidAt: dec(4) },
        // not paid: nothing received
        { id: "c", fee: 200, feeAgreed: true, created_at: dec(5), paidAt: null },
      ],
      now
    );
    expect(r.received).toBe(900);
  });

  it("a paid card with neither paid_amount nor fee counts as 0 and is never still negotiating", () => {
    const r = moneyTotals(
      [
        { id: "a", fee: null, feeAgreed: false, created_at: dec(1), paidAt: dec(2), paidAmount: null },
        { id: "b", fee: 300, feeAgreed: false, created_at: dec(3), paidAt: null },
      ],
      now
    );
    expect(r.received).toBe(0); // a's 0, not NaN
    expect(r.stillNegotiating).toBe(1); // only b
    expect(r.expectedLater).toBe(300);
  });

  it("agreed-this-month only counts this month's campaigns; a pending one adds nothing", () => {
    const r = moneyTotals(
      [
        { id: "a", fee: 450, feeAgreed: true, created_at: nov(20), paidAt: null },
        { id: "b", fee: 300, feeAgreed: false, created_at: dec(1), paidAt: null },
      ],
      now
    );
    expect(r.agreedThisMonth).toBe(0);
    expect(r.expectedLater).toBe(750);
  });

  it("the count and the RM figure come from the same cards", () => {
    // two negotiating campaigns: the count is 2 and the RM is their sum
    const r = moneyTotals(
      [
        { id: "a", fee: 300, feeAgreed: false, created_at: dec(1), paidAt: null },
        { id: "b", fee: 200, feeAgreed: false, created_at: dec(2), paidAt: null },
        { id: "c", fee: null, feeAgreed: false, created_at: dec(3), paidAt: null },
      ],
      now
    );
    expect(r.stillNegotiating).toBe(2);
    expect(r.expectedMaybe).toBe(500);
    expect(r.expectedLater).toBe(500);
  });
});
