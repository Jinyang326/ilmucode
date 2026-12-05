import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NextRequest } from "next/server";
import { createHmac } from "node:crypto";

vi.mock("@/lib/supabase", () => ({
  currentUserId: vi.fn(async () => "user-1"),
  supabaseAdmin: vi.fn(),
}));
vi.mock("@/lib/providers/instagram", () => ({ INSTAGRAM_API_URL: "https://ig.example.test" }));

import { currentUserId, supabaseAdmin } from "@/lib/supabase";
import { GET } from "./route";

/**
 * The callback's ownership guard: a shared Instagram account that another
 * user already linked is skipped — never taken over, whatever that row's
 * status — while her own rows upsert back to active. All ids, tokens and
 * handles are made up; the OAuth/token/accounts fetches are mocked.
 */

const SECRET = Buffer.from(new Uint8Array(32).fill(9)).toString("base64");

function signedState(userId: string): string {
  const payload = `${userId}.${Date.now() + 60_000}`;
  // oauthState signs with the DECODED 32-byte key, not the base64 string
  const sig = createHmac("sha256", Buffer.from(SECRET, "base64")).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

function req(params: Record<string, string>): NextRequest {
  return {
    nextUrl: { searchParams: new URLSearchParams(params) },
  } as unknown as NextRequest;
}

/** The connections fake: rows by (provider, external_account_id) with owner + status. */
function fakeDb(rows: { external_account_id: string; user_id: string; status: string; display_name?: string | null }[]) {
  const upserts: Record<string, unknown>[] = [];
  const db = {
    from: (table: string) => {
      if (table !== "connections") return {};
      const filters: [string, unknown][] = [];
      const obj: Record<string, unknown> = {
        select: (fields: string) => {
          void fields;
          return obj;
        },
        eq: (col: string, val: unknown) => (filters.push([col, val]), obj),
        maybeSingle: () => ({
          then: (onOk: (v: unknown) => void) =>
            Promise.resolve({
              // the ownership lookup: the row with this provider+external id
              data: rows.find((r) => r.external_account_id === filters[1][1]) ?? null,
              error: null,
            }).then(onOk),
        }),
        upsert: (row: Record<string, unknown>) => {
          upserts.push(row);
          return { then: (onOk: (v: unknown) => void) => Promise.resolve({ error: null }).then(onOk) };
        },
      };
      return obj;
    },
  };
  return { db: db as never, upserts };
}

/** Mock the two OAuth fetches: token exchange + assigned accounts. */
function mockMetaFetch(accounts: { id: string; username?: string }[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes("/oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "made-up-system-token" }));
      }
      if (url.includes("/me/assigned_instagram_accounts")) {
        return new Response(JSON.stringify({ data: accounts }));
      }
      return new Response("{}", { status: 404 });
    })
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(currentUserId).mockResolvedValue("user-1");
  process.env.META_APP_ID = "made-up-app";
  process.env.META_APP_SECRET = "made-up-secret";
  process.env.APP_BASE_URL = "https://app.example.test";
  process.env.CONNECTION_SECRET = SECRET;
});

afterEach(() => {
  delete process.env.META_APP_ID;
  delete process.env.META_APP_SECRET;
  delete process.env.APP_BASE_URL;
  delete process.env.CONNECTION_SECRET;
  vi.unstubAllGlobals();
});

describe("GET /api/connect/instagram/callback", () => {
  it("skips an account another user owns (no upsert, owner unchanged) and redirects skipped=1", async () => {
    const { db, upserts } = fakeDb([{ external_account_id: "ig-taken", user_id: "user-2", status: "active" }]);
    vi.mocked(supabaseAdmin).mockReturnValue(db);
    mockMetaFetch([{ id: "ig-taken", username: "taken_brand" }, { id: "ig-mine", username: "my_brand" }]);

    const res = await GET(req({ code: "made-up-code", state: signedState("user-1") }));
    const loc = res.headers.get("location") ?? "";

    expect(loc).toBe("https://app.example.test/?connected=instagram&skipped=1");
    // only her own account was upserted
    expect(upserts).toHaveLength(1);
    expect(upserts[0]).toMatchObject({ external_account_id: "ig-mine", user_id: "user-1", status: "active" });
  });

  it("another user's revoked row is skipped too, never re-owned", async () => {
    const { db, upserts } = fakeDb([{ external_account_id: "ig-taken", user_id: "user-2", status: "revoked" }]);
    vi.mocked(supabaseAdmin).mockReturnValue(db);
    mockMetaFetch([{ id: "ig-taken" }]);

    const res = await GET(req({ code: "made-up-code", state: signedState("user-1") }));
    expect(res.headers.get("location")).toBe("https://app.example.test/?connect_error=instagram_taken");
    expect(upserts).toHaveLength(0);
  });

  it("all accounts skipped → the instagram_taken redirect", async () => {
    // both shared accounts already belong to another user
    const { db } = fakeDb([
      { external_account_id: "ig-a", user_id: "user-2", status: "active" },
      { external_account_id: "ig-b", user_id: "user-3", status: "revoked" },
    ]);
    vi.mocked(supabaseAdmin).mockReturnValue(db);
    mockMetaFetch([{ id: "ig-a" }, { id: "ig-b" }]);

    const res = await GET(req({ code: "made-up-code", state: signedState("user-1") }));
    expect(res.headers.get("location")).toBe("https://app.example.test/?connect_error=instagram_taken");
  });

  it("her own revoked row upserts back to active; none skipped → the plain connected redirect", async () => {
    const { db, upserts } = fakeDb([{ external_account_id: "ig-mine", user_id: "user-1", status: "revoked" }]);
    vi.mocked(supabaseAdmin).mockReturnValue(db);
    mockMetaFetch([{ id: "ig-mine", username: "my_brand" }]);

    const res = await GET(req({ code: "made-up-code", state: signedState("user-1") }));
    expect(res.headers.get("location")).toBe("https://app.example.test/?connected=instagram");
    expect(upserts).toHaveLength(1);
    expect(upserts[0]).toMatchObject({ external_account_id: "ig-mine", user_id: "user-1", status: "active" });
  });
});
