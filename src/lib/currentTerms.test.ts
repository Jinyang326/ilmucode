import { describe, it, expect } from "vitest";
import { currentTerms, GROUPED_KINDS } from "./currentTerms";

type Row = { id: string; kind: string; description: string; amount: number | null; addon?: boolean; at: number };

const row = (id: string, kind: string, description: string, at: number, amount: number | null = null): Row => ({
  id,
  kind,
  description,
  amount,
  at,
});

const feeRow = (id: string, description: string, at: number, amount: number | null, addon = false): Row => ({
  id,
  kind: "fee",
  description,
  amount,
  addon,
  at,
});

describe("currentTerms", () => {
  it("fee: the latest row is current, the earlier ones are its history", () => {
    const rows = [
      row("f1", "fee", "RM250 for the collab", 1, 250),
      row("f2", "fee", "RM300 for the collab", 2, 300),
      row("f3", "fee", "RM350 for the collab", 3, 350),
    ];
    const { current, historyOf } = currentTerms(rows, (r) => r.at);
    expect(current.map((r) => r.id)).toEqual(["f3"]);
    expect(historyOf(current[0]).map((r) => r.id)).toEqual(["f1", "f2"]);
  });

  it("a draft deadline and a posting date both stay current (different things)", () => {
    const rows = [
      row("d1", "deadline", "draft due 20 Dec", 1),
      row("p1", "deadline", "post by 27 Dec", 2),
    ];
    const { current, historyOf } = currentTerms(rows, (r) => r.at);
    expect(current.map((r) => r.id)).toEqual(["d1", "p1"]);
    expect(historyOf(rows[0])).toEqual([]);
    expect(historyOf(rows[1])).toEqual([]);
  });

  it("same-thing deadlines join one line: the later row is current", () => {
    // measured case: the onsite date renegotiated from 25 Nov to 27 Nov
    const rows = [
      row("d1", "deadline", "onsite on 25 Nov 11am", 1),
      row("d2", "deadline", "onsite on 27 Nov", 2),
    ];
    const { current, historyOf } = currentTerms(rows, (r) => r.at);
    expect(current.map((r) => r.id)).toEqual(["d2"]);
    expect(historyOf(current[0]).map((r) => r.id)).toEqual(["d1"]);
  });

  it("payment_date groups only when the rows describe the same thing", () => {
    const rows = [
      row("p1", "payment_date", "payment on 20 Dec", 1),
      row("p2", "payment_date", "payment on 27 Dec", 3),
      row("p3", "payment_date", "pay the balance 15 Jan", 2),
    ];
    const { current } = currentTerms(rows, (r) => r.at);
    // p1 and p2 are the same payment conversation (p2 current, p1 history);
    // p3 is a different payment (the balance) and stays current
    expect(current.map((r) => r.id)).toEqual(["p2", "p3"]);
  });

  it("other kinds pass through unchanged, every row current", () => {
    const rows = [
      row("v1", "deliverable", "1 XHS video", 1),
      row("v2", "deliverable", "1 Douyin video", 2),
      row("u1", "usage_rights", "usage rights 30 days", 3),
    ];
    const { current, historyOf } = currentTerms(rows, (r) => r.at);
    expect(current.map((r) => r.id)).toEqual(["v1", "v2", "u1"]);
    expect(historyOf(rows[0])).toEqual([]);
  });

  it("a lone grouped row is current with empty history", () => {
    const rows = [row("f1", "fee", "RM500 fee", 1, 500)];
    const { current, historyOf } = currentTerms(rows, (r) => r.at);
    expect(current.map((r) => r.id)).toEqual(["f1"]);
    expect(historyOf(current[0])).toEqual([]);
  });

  it("mixed deal: one current fee, all deliverables, two different deadlines", () => {
    const rows = [
      row("v1", "deliverable", "1 XHS video", 1),
      row("f1", "fee", "RM500 for the collab", 2, 500),
      row("v2", "deliverable", "1 Douyin video", 3),
      row("f2", "fee", "RM650 for the collab", 4, 650),
      row("d1", "deadline", "draft due 20 Dec", 5),
      row("d2", "deadline", "post by 27 Dec", 6),
    ];
    const { current } = currentTerms(rows, (r) => r.at);
    expect(current.map((r) => r.id)).toEqual(["v1", "v2", "f2", "d1", "d2"]);
  });

  it("keeps the input order in current and sorts history by time", () => {
    const rows = [
      row("f2", "fee", "RM300 for the collab", 9, 300),
      row("f1", "fee", "RM250 for the collab", 2, 250),
      row("v1", "deliverable", "1 XHS video", 5),
    ];
    const { current, historyOf } = currentTerms(rows, (r) => r.at);
    expect(current.map((r) => r.id)).toEqual(["f2", "v1"]);
    expect(historyOf(current[0]).map((r) => r.id)).toEqual(["f1"]);
  });

  it("the grouped kinds are exactly fee, deadline and payment_date", () => {
    expect(GROUPED_KINDS).toEqual(["fee", "deadline", "payment_date"]);
  });

  it("base RM800 agreed + add-on RM150 agreed: base line current RM800, add-on line current RM150", () => {
    const rows = [
      feeRow("base", "package for 1 reel + 2 stories", 1, 800),
      feeRow("add", "extra story", 2, 150, true),
    ];
    const { current, historyOf } = currentTerms(rows, (r) => r.at);
    expect(current.map((r) => r.id)).toEqual(["base", "add"]);
    expect(current.find((r) => r.id === "base")?.amount).toBe(800);
    expect(current.find((r) => r.id === "add")?.amount).toBe(150);
    expect(historyOf(current[0])).toEqual([]);
    expect(historyOf(current[1])).toEqual([]);
  });

  it("counter-offers RM300 -> RM450 (not add-ons) still form one line", () => {
    const rows = [
      feeRow("c1", "counter-offer RM300 for the collab", 1, 300),
      feeRow("c2", "counter-offer RM450 for the collab", 2, 450),
    ];
    const { current, historyOf } = currentTerms(rows, (r) => r.at);
    expect(current.map((r) => r.id)).toEqual(["c2"]);
    expect(historyOf(current[0]).map((r) => r.id)).toEqual(["c1"]);
  });

  it("a later RM180 replaces the RM150 of the same add-on, not the main fee", () => {
    const rows = [
      feeRow("base", "package for 1 reel + 2 stories", 1, 800),
      feeRow("add-150", "extra story", 2, 150, true),
      feeRow("add-180", "extra story", 3, 180, true),
    ];
    const { current, historyOf } = currentTerms(rows, (r) => r.at);
    expect(current.map((r) => r.id)).toEqual(["base", "add-180"]);
    expect(historyOf(current[1]).map((r) => r.id)).toEqual(["add-150"]);
  });

  it("two different add-ons each keep their own current row", () => {
    const rows = [
      feeRow("base", "package for 1 reel + 2 stories", 1, 800),
      feeRow("add-story", "extra story", 2, 150, true),
      feeRow("add-raw", "raw files", 3, 200, true),
    ];
    const { current } = currentTerms(rows, (r) => r.at);
    expect(current.map((r) => r.id)).toEqual(["base", "add-story", "add-raw"]);
  });

  it("an add-on with no base fee still groups its own line", () => {
    const rows = [
      feeRow("add-150", "extra story", 1, 150, true),
      feeRow("add-180", "extra story", 2, 180, true),
    ];
    const { current, historyOf } = currentTerms(rows, (r) => r.at);
    expect(current.map((r) => r.id)).toEqual(["add-180"]);
    expect(historyOf(current[0]).map((r) => r.id)).toEqual(["add-150"]);
  });

  it("an add-on is never grouped with a same-thing non-add-on fee", () => {
    // "extra story" as the add-on and a fee line about the same words must
    // stay two lines: the add-on is priced on top, not a renegotiation
    const rows = [
      feeRow("base", "extra story", 1, 150),
      feeRow("add", "extra story", 2, 180, true),
    ];
    const { current } = currentTerms(rows, (r) => r.at);
    expect(current.map((r) => r.id)).toEqual(["base", "add"]);
  });

  it("posting dates join one line: a moved posting date is the current one", () => {
    // measured: "Post by 12 Dec" and "Push posting to 15 Dec" are the same
    // posting deadline renegotiated, but sameThing alone does not join them
    const rows = [
      row("d1", "deadline", "post by 12 Dec", 1),
      row("d2", "deadline", "push posting to 15 Dec", 2),
    ];
    const { current, historyOf } = currentTerms(rows, (r) => r.at);
    expect(current.map((r) => r.id)).toEqual(["d2"]);
    expect(historyOf(current[0]).map((r) => r.id)).toEqual(["d1"]);
  });

  it("onsite dates join one line, with or without the same words", () => {
    const rows = [
      row("d1", "deadline", "onsite 25 Nov 11am", 1),
      row("d2", "deadline", "onsite 27th", 2),
    ];
    const { current, historyOf } = currentTerms(rows, (r) => r.at);
    expect(current.map((r) => r.id)).toEqual(["d2"]);
    expect(historyOf(current[0]).map((r) => r.id)).toEqual(["d1"]);
  });

  it("a draft deadline and a posting date stay two current rows", () => {
    const rows = [
      row("d1", "deadline", "draft due 10 Dec", 1),
      row("d2", "deadline", "post by 15 Dec", 2),
    ];
    const { current, historyOf } = currentTerms(rows, (r) => r.at);
    expect(current.map((r) => r.id)).toEqual(["d1", "d2"]);
    expect(historyOf(rows[0])).toEqual([]);
    expect(historyOf(rows[1])).toEqual([]);
  });

  it("payment_date rows join one line when they share a purpose", () => {
    const rows = [
      row("p1", "payment_date", "payment 30 days after posting", 1),
      row("p2", "payment_date", "pay 2 weeks after upload", 2),
    ];
    const { current, historyOf } = currentTerms(rows, (r) => r.at);
    expect(current.map((r) => r.id)).toEqual(["p2"]);
    expect(historyOf(current[0]).map((r) => r.id)).toEqual(["p1"]);
  });

  it("a deadline with no purpose and an onsite deadline stay separate", () => {
    const rows = [
      row("d1", "deadline", "final delivery 18 Dec", 1),
      row("d2", "deadline", "shoot on 5 Dec", 2),
    ];
    const { current } = currentTerms(rows, (r) => r.at);
    expect(current.map((r) => r.id)).toEqual(["d1", "d2"]);
  });
});
