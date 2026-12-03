import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/supabase", () => ({
  currentUserClaims: vi.fn(),
  supabaseAdmin: vi.fn(),
}));

import { currentUserClaims, supabaseAdmin } from "@/lib/supabase";
import { GET } from "./route";

const mockClaims = vi.mocked(currentUserClaims);
const mockAdmin = vi.mocked(supabaseAdmin);

/** A fake admin client that answers the two table reads with fixed rows. */
function fakeDb() {
  const rowsFor = (table: string) =>
    table === "deals"
      ? {
          data: [
            { id: "d-1", created_at: "2026-12-01", owner_id: "user-1" },
            { id: "d-2", created_at: "2026-12-02", owner_id: "user-2" },
          ],
          error: null,
        }
      : {
          data: [{ deal_id: "d-1", amount_at_risk: "300", outcome: "pushed_back", acted_on: true }],
          error: null,
        };
  // both queries are awaited directly, one through .eq() and one without:
  // .select() and .eq() each return a thenable over the same rows
  const thenable = (table: string) => ({
    then: (resolve: (v: unknown) => unknown, reject: (v: unknown) => unknown) =>
      Promise.resolve(rowsFor(table)).then(resolve, reject),
    eq: () => thenable(table),
  });
  const db = {
    from: (table: string) => ({ select: () => thenable(table) }),
  };
  return db;
}

function req(path: string) {
  return new Request(`http://localhost/api/stats${path}`);
}

beforeEach(() => {
  mockClaims.mockReset();
  mockAdmin.mockReset();
  mockAdmin.mockReturnValue(fakeDb() as never);
  delete process.env.TEAM_EMAILS;
});

afterEach(() => {
  vi.clearAllMocks();
  delete process.env.TEAM_EMAILS;
});

describe("GET /api/stats", () => {
  it("a signed-in user gets their own numbers without ?all=1", async () => {
    mockClaims.mockResolvedValue({ id: "user-1", email: "creator@example.com" });
    const res = await GET(req(""));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.scope).toBe("mine");
    expect(body.imports).toBe(1); // user-1 owns d-1 only
  });

  it("a visitor without a session gets 401", async () => {
    mockClaims.mockResolvedValue(null);
    const res = await GET(req(""));
    expect(res.status).toBe(401);
  });

  it("?all=1 is 403 for a signed-in user whose email is not in TEAM_EMAILS", async () => {
    process.env.TEAM_EMAILS = "team@example.com";
    mockClaims.mockResolvedValue({ id: "user-1", email: "creator@example.com" });
    const res = await GET(req("?all=1"));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("Project-wide stats are team-only.");
  });

  it("?all=1 is 403 for a visitor", async () => {
    process.env.TEAM_EMAILS = "team@example.com";
    mockClaims.mockResolvedValue(null);
    const res = await GET(req("?all=1"));
    expect(res.status).toBe(403);
  });

  it("?all=1 is 403 when TEAM_EMAILS is empty (nobody but the team's own config)", async () => {
    mockClaims.mockResolvedValue({ id: "user-1", email: "creator@example.com" });
    const res = await GET(req("?all=1"));
    expect(res.status).toBe(403);
  });

  it("?all=1 is 403 when the claim carries no email", async () => {
    process.env.TEAM_EMAILS = "team@example.com";
    mockClaims.mockResolvedValue({ id: "user-1", email: null });
    const res = await GET(req("?all=1"));
    expect(res.status).toBe(403);
  });

  it("?all=1 serves the project numbers to a team member", async () => {
    process.env.TEAM_EMAILS = "team@example.com, other@example.com";
    mockClaims.mockResolvedValue({ id: "user-1", email: "Team@Example.com" }); // case-insensitive
    const res = await GET(req("?all=1"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.scope).toBe("project");
    expect(body.imports).toBe(2); // every non-demo deal
    expect(body.users).toBe(2);
  });
});
