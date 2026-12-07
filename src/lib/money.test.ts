import { describe, it, expect } from "vitest";
import {
  matchRateItem,
  computeMoneyAtRisk,
  formatRM,
  moneyTotals,
  donutAmounts,
  rangeOf,
  parseMoneyHash,
  parseAmountInput,
  DEFAULT_MONEY_QUERY,
  type MoneyCard,
} from "./money";

describe("formatRM", () => {
  it("groups thousands, keeps up to two decimals", () => {
    expect(formatRM(1000)).toBe("RM1,000");
    expect(formatRM(800)).toBe("RM800");
    expect(formatRM(1200.5)).toBe("RM1,200.50");
  });
});

describe("donutAmounts", () => {
  const card = {
    id: "d1",
    client_name: "Glow",
    fee: 1000,
    feeAgreed: true,
    agreedAt: "2026-12-01T00:00:00Z",
    created_at: "2026-11-01T00:00:00Z",
    paidAt: "2026-12-07T06:00:00Z",
    paidAmount: 800,
  } satisfies MoneyCard;

  it("received uses the stored paid amount, agreed the fee", () => {
    expect(donutAmounts([card], "received")).toEqual([{ id: "d1", amount: 800 }]);
    expect(donutAmounts([card], "agreed")).toEqual([{ id: "d1", amount: 1000 }]);
    expect(donutAmounts([card], "expected")).toEqual([{ id: "d1", amount: 1000 }]);
  });

  it("the received slices sum to moneyTotals' received for the same cards", () => {
    const sum = donutAmounts([card], "received").reduce((s, x) => s + x.amount, 0);
    expect(sum).toBe(moneyTotals([card], { from: null, to: null }).received);
  });

  it("a paid card with no stored amount falls back to its fee", () => {
    const paidNoAmount = { ...card, paidAmount: null, fee: 500 } satisfies MoneyCard;
    expect(donutAmounts([paidNoAmount], "received")).toEqual([{ id: "d1", amount: 500 }]);
  });
});

describe("parseAmountInput", () => {
  it.each([
    ["700", 700],
    ["700.5", 700.5],
    ["700.50", 700.5],
    ["RM700", 700],
    ["rm 700", 700],
    ["RM 1,200", 1200],
    ["1,200.50", 1200.5],
    ["0", 0],
    [" 700 ", 700],
  ] as const)("accepts %j", (text, amount) => {
    expect(parseAmountInput(text)).toEqual({ ok: true, amount });
  });

  it.each([
    ["abc"],
    ["RM"],
    ["7 00"],
    ["1.2.3"],
    ["-50"],
    ["700 MYR"],
    ["1e3"],
    ["1,2"],
    ["700.123"],
  ] as const)("refuses %j", (text) => {
    expect(parseAmountInput(text)).toEqual({ ok: false });
  });

  it("empty (or spaces only) means no amount", () => {
    expect(parseAmountInput("")).toEqual({ ok: true, amount: null });
    expect(parseAmountInput("   ")).toEqual({ ok: true, amount: null });
  });
});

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

describe("rangeOf", () => {
  it("this month is the calendar month of now", () => {
    const r = rangeOf("this_month", new Date(2026, 11, 5));
    expect(r.from).toEqual(new Date(2026, 11, 1, 0, 0, 0, 0));
    expect(r.to).toEqual(new Date(2026, 11, 31, 23, 59, 59, 999));
  });

  it("last month on 1 Dec is November, not a day-count back", () => {
    const r = rangeOf("last_month", new Date(2026, 11, 1));
    expect(r.from).toEqual(new Date(2026, 10, 1, 0, 0, 0, 0));
    expect(r.to).toEqual(new Date(2026, 10, 30, 23, 59, 59, 999));
  });

  it("last month rolls over the year: 31 Jan -> December of the year before", () => {
    const r = rangeOf("last_month", new Date(2027, 0, 31));
    expect(r.from).toEqual(new Date(2026, 11, 1, 0, 0, 0, 0));
    expect(r.to).toEqual(new Date(2026, 11, 31, 23, 59, 59, 999));
  });

  it("last 3 months starts two months back and ends at this month's end", () => {
    const r = rangeOf("last3", new Date(2026, 11, 5));
    expect(r.from).toEqual(new Date(2026, 9, 1, 0, 0, 0, 0));
    expect(r.to).toEqual(new Date(2026, 11, 31, 23, 59, 59, 999));
  });

  it("last 3 months crossing a year boundary still uses whole months", () => {
    const r = rangeOf("last3", new Date(2027, 1, 10));
    expect(r.from).toEqual(new Date(2026, 11, 1, 0, 0, 0, 0));
    expect(r.to).toEqual(new Date(2027, 1, 28, 23, 59, 59, 999));
  });

  it("this year is Jan 1 to Dec 31, and 2024's February runs to the 29th (leap year)", () => {
    const r = rangeOf("this_year", new Date(2024, 1, 15));
    expect(r.from).toEqual(new Date(2024, 0, 1, 0, 0, 0, 0));
    expect(r.to).toEqual(new Date(2024, 11, 31, 23, 59, 59, 999));
    const feb = rangeOf("this_month", new Date(2024, 1, 15));
    expect(feb.to).toEqual(new Date(2024, 1, 29, 23, 59, 59, 999));
    // and a common year's February ends on the 28th
    const feb27 = rangeOf("this_month", new Date(2027, 1, 15));
    expect(feb27.to).toEqual(new Date(2027, 1, 28, 23, 59, 59, 999));
  });

  it("all time is unbounded", () => {
    const r = rangeOf("all_time", new Date(2026, 11, 5));
    expect(r.from).toBeNull();
    expect(r.to).toBeNull();
  });
});

describe("parseMoneyHash", () => {
  it("an empty or plain #money hash is This month with no search", () => {
    expect(parseMoneyHash("#money")).toEqual(DEFAULT_MONEY_QUERY);
    expect(parseMoneyHash("")).toEqual(DEFAULT_MONEY_QUERY);
    expect(parseMoneyHash("#money?")).toEqual(DEFAULT_MONEY_QUERY);
  });

  it("reads range and q", () => {
    expect(parseMoneyHash("#money?range=last3&q=bloom")).toEqual({
      preset: "last3",
      from: null,
      to: null,
      q: "bloom",
    });
  });

  it("reads a custom range's days", () => {
    expect(parseMoneyHash("#money?range=custom&from=2026-11-01&to=2026-11-30")).toEqual({
      preset: "custom",
      from: "2026-11-01",
      to: "2026-11-30",
      q: "",
    });
  });

  it("bad values fall back to This month", () => {
    expect(parseMoneyHash("#money?range=someday").preset).toBe("this_month");
    expect(parseMoneyHash("#money?range=whatever&q=hi")).toEqual({
      preset: "this_month",
      from: null,
      to: null,
      q: "hi",
    });
  });

  it("a custom range without usable days falls back to This month", () => {
    // no days at all
    expect(parseMoneyHash("#money?range=custom").preset).toBe("this_month");
    // garbage days
    expect(parseMoneyHash("#money?range=custom&from=soon&to=later").preset).toBe("this_month");
    // To before From
    expect(
      parseMoneyHash("#money?range=custom&from=2026-11-30&to=2026-11-01").preset
    ).toBe("this_month");
    // an impossible date
    expect(parseMoneyHash("#money?range=custom&from=2026-02-30&to=2026-03-01").preset).toBe(
      "this_month"
    );
  });
});

describe("moneyTotals", () => {
  const now = new Date("2026-12-05T12:00:00");
  // the scope the Money tab defaults to: December 2026, no search
  const dec = { from: rangeOf("this_month", now).from, to: rangeOf("this_month", now).to, query: "" };
  const nov = { from: rangeOf("last_month", now).from, to: rangeOf("last_month", now).to, query: "" };
  const decS = (n: number) => `2026-12-${String(n).padStart(2, "0")}T10:00:00`;
  const novS = (n: number) => `2026-11-${String(n).padStart(2, "0")}T10:00:00`;

  /** An agreed card: agreedAt defaults to its own creation when not set. */
  const card = (over: Partial<MoneyCard>): MoneyCard => ({
    id: "x",
    client_name: "Brand",
    fee: null,
    feeAgreed: false,
    agreedAt: null,
    created_at: decS(1),
    paidAt: null,
    ...over,
  });

  it("a pending fee is Still negotiating and Expected later; an agreed one is Agreed", () => {
    const r = moneyTotals(
      [
        card({ id: "a", client_name: "A", fee: 300, created_at: decS(1) }),
        card({ id: "b", client_name: "B", fee: 450, feeAgreed: true, created_at: decS(2) }),
      ],
      dec
    );
    expect(r).toMatchObject({
      agreed: 450,
      expectedLater: 750,
      expectedSure: 450,
      expectedMaybe: 300,
      stillNegotiating: 1,
      received: 0,
    });
    expect(r.receivedCards).toHaveLength(0);
    expect(r.agreedCards.map((c) => c.id)).toEqual(["b"]);
    expect(r.expectedLaterCards.map((c) => c.id).sort()).toEqual(["a", "b"]);
  });

  it("a campaign with no fee is never still negotiating — it is not in Expected later either", () => {
    const r = moneyTotals([card({ id: "a", fee: null, created_at: decS(1) })], dec);
    expect(r.stillNegotiating).toBe(0);
    expect(r.expectedLater).toBe(0);
    expect(r.expectedMaybe).toBe(0);
  });

  it("a paid campaign is out of Expected later and not still negotiating", () => {
    const r = moneyTotals(
      [
        card({ id: "a", fee: 600, feeAgreed: true, created_at: decS(1), paidAt: decS(3) }),
        card({ id: "b", fee: 300, created_at: decS(2) }),
      ],
      dec
    );
    expect(r.stillNegotiating).toBe(1); // only b
    expect(r.expectedLater).toBe(300); // b's fee; a is paid
  });

  it("Received counts only payments inside the range, paid_amount ?? fee", () => {
    const r = moneyTotals(
      [
        // paid inside December after 0011: the stored amount wins, even if the fee moved since
        card({ id: "a", fee: 700, feeAgreed: true, created_at: decS(1), paidAt: decS(3), paidAmount: 600 }),
        // paid inside December before 0011: no stored amount, the fee is the best figure
        card({ id: "b", fee: 300, feeAgreed: true, created_at: decS(2), paidAt: decS(4) }),
        // paid LAST month: outside this month's range
        card({ id: "c", fee: 250, feeAgreed: true, created_at: novS(1), paidAt: novS(20) }),
        // not paid: nothing received
        card({ id: "d", fee: 200, feeAgreed: true, created_at: decS(5) }),
      ],
      dec
    );
    expect(r.received).toBe(900);
    expect(r.receivedCards.map((c) => c.id)).toEqual(["a", "b"]);
    // and last month's range sees only c
    const lastMonth = moneyTotals(
      [
        card({ id: "a", fee: 700, feeAgreed: true, paidAt: decS(3), paidAmount: 600 }),
        card({ id: "c", fee: 250, feeAgreed: true, paidAt: novS(20) }),
      ],
      nov
    );
    expect(lastMonth.received).toBe(250);
    expect(lastMonth.receivedCards.map((c) => c.id)).toEqual(["c"]);
  });

  it("a paid card with neither paid_amount nor fee counts as 0 and is never still negotiating", () => {
    const r = moneyTotals(
      [
        card({ id: "a", fee: null, paidAt: decS(2), paidAmount: null }),
        card({ id: "b", fee: 300, created_at: decS(3) }),
      ],
      dec
    );
    expect(r.received).toBe(0); // a's 0, not NaN
    expect(r.stillNegotiating).toBe(1); // only b
    expect(r.expectedLater).toBe(300);
  });

  it("Agreed uses the price's sentAt, falling back to the campaign's created_at", () => {
    // a: the price message landed on 20 Nov — the card was created 1 Dec
    const a = card({
      id: "a",
      fee: 450,
      feeAgreed: true,
      created_at: decS(1),
      agreedAt: novS(20),
    });
    // b: no price message of its own; the campaign's creation is the best date
    const b = card({ id: "b", fee: 300, feeAgreed: true, created_at: decS(2), agreedAt: null });
    expect(moneyTotals([a, b], dec).agreed).toBe(300); // only b in December
    expect(moneyTotals([a, b], nov).agreed).toBe(450); // only a in November
  });

  it("a custom range is inclusive on both ends", () => {
    // a custom 1–30 Nov range is inclusive on both ends
    const scope = {
      from: new Date("2026-11-01T00:00:00"),
      to: new Date("2026-11-30T23:59:59.999"),
      query: "",
    };
    const r = moneyTotals(
      [
        card({ id: "edge-in", fee: 100, feeAgreed: true, agreedAt: "2026-11-01T00:00:00" }),
        card({ id: "edge-out", fee: 100, feeAgreed: true, agreedAt: "2026-11-30T23:59:59.999" }),
        card({ id: "day-before", fee: 100, feeAgreed: true, agreedAt: "2026-10-31T23:59:59.999" }),
        card({ id: "day-after", fee: 100, feeAgreed: true, agreedAt: "2026-12-01T00:00:00" }),
      ],
      scope
    );
    expect(r.agreedCards.map((c) => c.id).sort()).toEqual(["edge-in", "edge-out"]);
    expect(r.agreed).toBe(200);
  });

  it("Expected later ignores the range but follows the search", () => {
    const cards = [
      card({ id: "a", client_name: "Bloom Tea", fee: 450, feeAgreed: true, created_at: novS(1) }),
      card({ id: "b", client_name: "Quiet Labs", fee: 300, created_at: novS(2) }),
    ];
    // agreed in November, not paid: nothing agreed for December's range…
    expect(moneyTotals(cards, dec).agreed).toBe(0);
    // …but the money is still coming, so Expected later holds all of it
    expect(moneyTotals(cards, dec).expectedLater).toBe(750);
    // the search narrows it to one brand
    const search = { ...dec, query: "bloom" };
    const r = moneyTotals(cards, search);
    expect(r.expectedLater).toBe(450);
    expect(r.expectedLaterCards.map((c) => c.id)).toEqual(["a"]);
  });

  it("the search narrows every number and list, case-insensitively", () => {
    const cards = [
      card({ id: "a", client_name: "Bloom Tea", fee: 450, feeAgreed: true, created_at: decS(1) }),
      card({ id: "b", client_name: "Quiet Labs", fee: 300, created_at: decS(2) }),
      card({ id: "c", client_name: "Bloom Care", fee: 150, created_at: decS(3), paidAt: decS(4), paidAmount: 150 }),
    ];
    const r = moneyTotals(cards, { ...dec, query: "BLOOM" });
    expect(r.agreed).toBe(450); // Bloom Tea only
    expect(r.agreedCards.map((c) => c.id)).toEqual(["a"]);
    expect(r.received).toBe(150); // Bloom Care's payment
    expect(r.receivedCards.map((c) => c.id)).toEqual(["c"]);
    expect(r.expectedMaybe).toBe(0); // Quiet Labs is not a Bloom
    expect(r.stillNegotiating).toBe(0);
    expect(r.expectedLater).toBe(450);
    // and a search that matches nothing zeroes every box
    const none = moneyTotals(cards, { ...dec, query: "zzz" });
    expect(none.agreed).toBe(0);
    expect(none.received).toBe(0);
    expect(none.expectedLater).toBe(0);
  });

  it("the count and the RM figure come from the same cards", () => {
    // two negotiating campaigns: the count is 2 and the RM is their sum
    const r = moneyTotals(
      [
        card({ id: "a", client_name: "A", fee: 300, created_at: decS(1) }),
        card({ id: "b", client_name: "B", fee: 200, created_at: decS(2) }),
        card({ id: "c", client_name: "C", fee: null, created_at: decS(3) }),
      ],
      dec
    );
    expect(r.stillNegotiating).toBe(2);
    expect(r.expectedMaybe).toBe(500);
    expect(r.expectedLater).toBe(500);
  });

  it("all time has no bounds: a payment from any year counts", () => {
    const r = moneyTotals(
      [card({ id: "old", fee: 100, feeAgreed: true, created_at: "2020-01-01T10:00:00", paidAt: "2020-06-15T10:00:00", paidAmount: 100 })],
      { from: null, to: null, query: "" }
    );
    expect(r.received).toBe(100);
  });
});
