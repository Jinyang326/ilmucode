import { describe, it, expect } from "vitest";
import { canAccess } from "./dealRules";

const owner = "user-a";
const other = "user-b";
const own = { owner_id: owner, is_demo: false };
const demo = { owner_id: null, is_demo: true };

describe("canAccess", () => {
  it("lets anyone read the demo deal, signed in or not", () => {
    expect(canAccess(demo, null, "read").ok).toBe(true);
    expect(canAccess(demo, other, "read").ok).toBe(true);
  });

  it("keeps the demo deal read-only for everyone", () => {
    expect(canAccess(demo, null, "write")).toMatchObject({ ok: false, status: 403 });
    expect(canAccess(demo, owner, "write")).toMatchObject({ ok: false, status: 403 });
  });

  it("lets the owner read and change their own deal", () => {
    expect(canAccess(own, owner, "read").ok).toBe(true);
    expect(canAccess(own, owner, "write").ok).toBe(true);
  });

  it("hides another creator's deal, as if it did not exist", () => {
    expect(canAccess(own, other, "read")).toMatchObject({ ok: false, status: 404 });
    expect(canAccess(own, other, "write")).toMatchObject({ ok: false, status: 404 });
    expect(canAccess(own, null, "read")).toMatchObject({ ok: false, status: 404 });
  });

  it("asks a visitor who is not signed in to sign in before changing anything", () => {
    expect(canAccess(own, null, "write")).toMatchObject({ ok: false, status: 401 });
  });

  it("treats a deal with no owner as nobody's, except the demo", () => {
    const orphan = { owner_id: null, is_demo: false };
    expect(canAccess(orphan, null, "read")).toMatchObject({ ok: false, status: 404 });
    expect(canAccess(orphan, owner, "write")).toMatchObject({ ok: false, status: 404 });
  });
});
