import { describe, it, expect } from "vitest";
import { latestPrice, type LatestFeeRow } from "./latestPrice";

const fee = (over: Partial<LatestFeeRow>): LatestFeeRow => ({
  id: `t-${Math.random()}`,
  kind: "fee",
  addon: false,
  amount: null,
  description: "fee for the collab",
  status: "proposed",
  ...over,
});

describe("latestPrice", () => {
  it("RM800 base + agreed RM150 add-on -> total 950, amount stays 800", () => {
    const r = latestPrice([
      fee({ id: "main", amount: 800, status: "agreed", description: "package for 1 reel + 2 stories" }),
      fee({ id: "add-1", addon: true, amount: 150, status: "agreed", description: "extra story" }),
    ]);
    expect(r.total).toBe(950);
    expect(r.main?.id).toBe("main");
    expect(r.main?.amount).toBe(800);
    expect(r.addons).toEqual([
      { termId: "add-1", amount: 150, description: "extra story", status: "agreed" },
    ]);
  });

  it("RM800 base + pending RM150 add-on -> total 800, the add-on listed as pending", () => {
    const r = latestPrice([
      fee({ id: "main", amount: 800, status: "agreed" }),
      fee({ id: "add-1", addon: true, amount: 150, status: "proposed", description: "extra story" }),
    ]);
    expect(r.total).toBe(800);
    expect(r.addons[0].status).toBe("proposed");
  });

  it("no base, agreed add-on RM200 -> total 200 with no main fee", () => {
    const r = latestPrice([
      fee({ id: "add-1", addon: true, amount: 200, status: "agreed", description: "rush delivery" }),
    ]);
    expect(r.main).toBeNull();
    expect(r.total).toBe(200);
    expect(r.addons).toHaveLength(1);
  });

  it("a rejected or amount-less add-on never adds to the total", () => {
    const r = latestPrice([
      fee({ id: "main", amount: 800, status: "agreed" }),
      fee({ id: "add-1", addon: true, amount: 150, status: "rejected", description: "extra story" }),
      fee({ id: "add-2", addon: true, amount: null, status: "agreed", description: "raw files" }),
    ]);
    expect(r.total).toBe(800);
    expect(r.addons).toHaveLength(2);
  });

  it("a lone main fee keeps its own total", () => {
    const r = latestPrice([fee({ id: "main", amount: 500, status: "agreed" })]);
    expect(r.total).toBe(500);
    expect(r.addons).toEqual([]);
  });

  it("no fee with an amount at all -> total null", () => {
    const r = latestPrice([fee({ id: "add-1", addon: true, amount: null, status: "proposed", description: "raw files" })]);
    expect(r.total).toBeNull();
  });

  it("amounts stored as strings (numeric columns) are read as numbers", () => {
    const r = latestPrice([
      fee({ id: "main", amount: "800", status: "agreed" }),
      fee({ id: "add-1", addon: true, amount: "150", status: "agreed", description: "extra story" }),
    ]);
    expect(r.total).toBe(950);
  });
});
