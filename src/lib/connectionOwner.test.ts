import { describe, it, expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ownedByAnotherUser } from "./connectionOwner";

/**
 * The ownership check behind every connect path. All ids are made up; the
 * fake db answers the one select (provider + external_account_id) with a
 * made-up row or none.
 */

function fakeDb(row: { user_id: string } | null) {
  const seen: { table: string; filters: [string, unknown][] }[] = [];
  const db = {
    from: (table: string) => {
      const filters: [string, unknown][] = [];
      const obj: Record<string, unknown> = {
        select: (fields: string) => {
          void fields;
          seen.push({ table, filters });
          return obj;
        },
        eq: (col: string, val: unknown) => (filters.push([col, val]), obj),
        maybeSingle: () => ({
          then: (onOk: (v: unknown) => void) => Promise.resolve({ data: row, error: null }).then(onOk),
        }),
      };
      return obj;
    },
  };
  return { db: db as unknown as SupabaseClient, seen };
}

/** The select answering with a storage error instead of a row. */
function failingDb() {
  const db = {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: () => ({
              then: (onOk: (v: unknown) => void) =>
                Promise.resolve({ data: null, error: { message: "made-up storage failure" } }).then(onOk),
            }),
          }),
        }),
      }),
    }),
  };
  return db as unknown as SupabaseClient;
}

describe("ownedByAnotherUser", () => {
  it("true for another user's active row", async () => {
    const { db, seen } = fakeDb({ user_id: "user-b" });
    expect(await ownedByAnotherUser(db, "instagram", "ig-1", "user-a")).toBe(true);
    expect(seen[0].filters).toEqual([
      ["provider", "instagram"],
      ["external_account_id", "ig-1"],
    ]);
  });

  it("true for another user's revoked row too (a revoked row still names its owner)", async () => {
    const { db } = fakeDb({ user_id: "user-b" });
    expect(await ownedByAnotherUser(db, "wechat", "wx-bot-1", "user-a")).toBe(true);
  });

  it("false for her own row", async () => {
    const { db } = fakeDb({ user_id: "user-a" });
    expect(await ownedByAnotherUser(db, "instagram", "ig-1", "user-a")).toBe(false);
  });

  it("false when no row exists yet", async () => {
    const { db } = fakeDb(null);
    expect(await ownedByAnotherUser(db, "whatsapp_business", "pn-1", "user-a")).toBe(false);
  });
});

describe("ownedByAnotherUser (fail closed)", () => {
  it("throws on a DB error instead of answering false (false would re-own the row)", async () => {
    await expect(ownedByAnotherUser(failingDb(), "instagram", "ig-1", "user-a")).rejects.toThrow(
      "made-up storage failure"
    );
  });
});
