import { describe, it, expect } from "vitest";
import { currentTerms, GROUPED_KINDS } from "./currentTerms";

type Row = { id: string; kind: string; description: string; amount: number | null; at: number };

const row = (id: string, kind: string, description: string, at: number, amount: number | null = null): Row => ({
  id,
  kind,
  description,
  amount,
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
