import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NextRequest } from "next/server";

vi.mock("@/lib/supabase", () => ({
  currentUserId: vi.fn(async () => "user-1"),
  supabaseAdmin: vi.fn(),
}));

import { currentUserId, supabaseAdmin } from "@/lib/supabase";
import { POST } from "./route";

/**
 * The disconnect route's checks. All ids are made up; the fake db records
 * the update's patch and filters and returns a made-up row count.
 */

const mockCurrentUserId = vi.mocked(currentUserId);
const mockSupabaseAdmin = vi.mocked(supabaseAdmin);

function req(body: unknown, contentType = "application/json"): NextRequest {
  return {
    headers: new Headers({ "content-type": contentType }),
    json: () => (typeof body === "string" ? Promise.reject(new Error("bad json")) : Promise.resolve(body)),
  } as unknown as NextRequest;
}

/** The connections update chain: update().eq().eq().neq().select(). */
function fakeDb(reply: { data: Record<string, unknown>[] | null; error: { message: string } | null }) {
  const seen: { table: string; patch: Record<string, unknown>; filters: [string, unknown][] }[] = [];
  const db = {
    from: (table: string) => {
      const filters: [string, unknown][] = [];
      const obj: Record<string, unknown> = {
        update: (patch: Record<string, unknown>) => {
          seen.push({ table, patch, filters });
          return obj;
        },
        eq: (col: string, val: unknown) => (filters.push([col, val]), obj),
        neq: (col: string, val: unknown) => (filters.push([`${col}!=`, val]), obj),
        select: () => ({
          then: (onOk: (v: unknown) => void) => Promise.resolve(reply).then(onOk),
        }),
      };
      return obj;
    },
  };
  return { db: db as never, seen };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockCurrentUserId.mockResolvedValue("user-1");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/connect/disconnect", () => {
  it("revokes this user's rows of the provider and answers the count", async () => {
    const { db, seen } = fakeDb({ data: [{ id: "conn-1" }, { id: "conn-2" }], error: null });
    mockSupabaseAdmin.mockReturnValue(db);
    const res = await POST(req({ provider: "wechat" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ disconnected: 2 });

    expect(seen).toHaveLength(1);
    expect(seen[0].table).toBe("connections");
    expect(seen[0].patch).toEqual({ status: "revoked", token_encrypted: null });
    // scoped to this user, this provider, rows not already revoked — never deleted
    expect(seen[0].filters).toEqual([
      ["user_id", "user-1"],
      ["provider", "wechat"],
      ["status!=", "revoked"],
    ]);
  });

  it("0 is a fine answer (already disconnected)", async () => {
    const { db } = fakeDb({ data: [], error: null });
    mockSupabaseAdmin.mockReturnValue(db);
    const res = await POST(req({ provider: "wechat" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ disconnected: 0 });
  });

  it("401 when signed out", async () => {
    mockCurrentUserId.mockResolvedValue(null);
    const res = await POST(req({ provider: "wechat" }));
    expect(res.status).toBe(401);
  });

  it("400 when the body is not JSON", async () => {
    const res = await POST(req("not-json"));
    expect(res.status).toBe(400);
  });

  it("400 when the provider is not one of the three", async () => {
    for (const provider of ["telegram", "", undefined, 7]) {
      const res = await POST(req({ provider }));
      expect(res.status).toBe(400);
    }
  });

  it("415 when the content type is not JSON (blocks plain cross-site form posts)", async () => {
    const res = await POST(req({ provider: "wechat" }, "application/x-www-form-urlencoded"));
    expect(res.status).toBe(415);
  });

  it("500 with the error text when the update fails", async () => {
    const { db } = fakeDb({ data: null, error: { message: "made-up storage failure" } });
    mockSupabaseAdmin.mockReturnValue(db);
    const res = await POST(req({ provider: "wechat" }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "made-up storage failure" });
  });
  it("with a connectionId, revokes only that account of hers", async () => {
    const { db, seen } = fakeDb({ data: [{ id: "conn-2" }], error: null });
    mockSupabaseAdmin.mockReturnValue(db);
    const res = await POST(req({ provider: "instagram", connectionId: "conn-2" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ disconnected: 1 });
    // still scoped to this user and provider: another user's id matches nothing
    expect(seen[0].filters).toEqual([
      ["user_id", "user-1"],
      ["provider", "instagram"],
      ["status!=", "revoked"],
      ["id", "conn-2"],
    ]);
  });

  it("a connectionId that is not a string is a 400", async () => {
    const { db } = fakeDb({ data: [], error: null });
    mockSupabaseAdmin.mockReturnValue(db);
    const res = await POST(req({ provider: "instagram", connectionId: 42 }));
    expect(res.status).toBe(400);
  });
});
