import { describe, it, expect } from "vitest";
import { isTermId, parseTermEdit, toTermUpdate } from "./termEdit";

describe("isTermId", () => {
  it("accepts a UUID term id", () => {
    expect(isTermId("22222222-2222-4222-8222-222222222222")).toBe(true);
  });
  it("rejects a term id that is not a UUID", () => {
    expect(isTermId("not-a-uuid")).toBe(false);
    expect(isTermId("")).toBe(false);
    expect(isTermId("22222222-2222-2222-2222-222222222222")).toBe(false); // no version/variant nibbles
  });
});

describe("parseTermEdit", () => {
  it("accepts a valid single-field edit", () => {
    const r = parseTermEdit({ amount: 600 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.patch).toEqual({ amount: 600 });
  });

  it("accepts a valid multi-field edit", () => {
    const r = parseTermEdit({ status: "agreed", description: "RM600 for 1 XHS video", amount: 600 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.patch).toEqual({ status: "agreed", description: "RM600 for 1 XHS video", amount: 600 });
  });

  it("rejects an empty body", () => {
    expect(parseTermEdit({}).ok).toBe(false);
  });

  it("rejects an unknown key", () => {
    expect(parseTermEdit({ price: 600 }).ok).toBe(false);
  });

  it("rejects a bad status", () => {
    expect(parseTermEdit({ status: "maybe" }).ok).toBe(false);
  });

  it("rejects an empty description", () => {
    expect(parseTermEdit({ description: "" }).ok).toBe(false);
  });

  it("an empty description says to write what was agreed", () => {
    const r = parseTermEdit({ description: "" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("Write what was agreed.");
  });

  it("rejects a negative amount", () => {
    expect(parseTermEdit({ amount: -1 }).ok).toBe(false);
  });

  it("a bad amount says it must be a number, 0 or more", () => {
    for (const body of [{ amount: -50 }, { amount: "abc" }]) {
      const r = parseTermEdit(body);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toBe("Amount must be a number, 0 or more.");
    }
  });

  it("allows amount null, to clear a price", () => {
    const r = parseTermEdit({ amount: null });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.patch.amount).toBeNull();
  });
});

describe("toTermUpdate", () => {
  it("maps the edited fields, sets updated_by creator and an ISO updated_at", () => {
    const before = new Date();
    const update = toTermUpdate({ kind: "fee", status: "agreed", amount: 600 });
    const after = new Date();
    expect(update).toMatchObject({ kind: "fee", status: "agreed", amount: 600, updated_by: "creator" });
    const updatedAt = new Date(String(update.updated_at));
    expect(updatedAt.valueOf()).toBeGreaterThanOrEqual(before.valueOf());
    expect(updatedAt.valueOf()).toBeLessThanOrEqual(after.valueOf());
    expect(String(update.updated_at)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  });

  it("maps description and amount null", () => {
    const update = toTermUpdate({ description: "1 XHS video", amount: null });
    expect(update).toMatchObject({ description: "1 XHS video", amount: null, updated_by: "creator" });
  });
});
