import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextResponse } from "next/server";

vi.mock("@/lib/dealAccess", () => ({ loadDeal: vi.fn() }));

import { loadDeal } from "@/lib/dealAccess";
import { PATCH } from "./route";

const mockLoadDeal = vi.mocked(loadDeal);

const dealId = "11111111-1111-4111-8111-111111111111";
const termId = "22222222-2222-4222-8222-222222222222";

/** A fake of the admin client's from().update().eq().eq().select() chain. */
function fakeDb(result: { data: Record<string, unknown>[] | null; error: string | null }) {
  const seen = { tables: [] as string[], update: null as Record<string, unknown> | null, eqs: [] as [string, string][] };
  const db = {
    from: (table: string) => {
      seen.tables.push(table);
      return {
        update: (u: Record<string, unknown>) => {
          seen.update = u;
          const eq = (col: string, val: string) => {
            seen.eqs.push([col, val]);
            return { eq, select: async () => result };
          };
          return { eq };
        },
      };
    },
  };
  return { db, seen };
}

function access(db: ReturnType<typeof fakeDb>["db"]) {
  return { ok: true, deal: { id: dealId }, userId: "user-1", db } as unknown as Awaited<
    ReturnType<typeof loadDeal>
  >;
}

function req(body: string | null) {
  return { json: body === null ? () => Promise.reject(new Error("not JSON")) : () => Promise.resolve(JSON.parse(body)) };
}

const params = Promise.resolve({ id: dealId, termId });

beforeEach(() => {
  mockLoadDeal.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("PATCH /api/deals/:id/terms/:termId", () => {
  it("returns the loadDeal error response as is (403 for the demo deal)", async () => {
    const response = NextResponse.json({ error: "demo deal is read-only" }, { status: 403 });
    mockLoadDeal.mockResolvedValue({ ok: false, response } as unknown as Awaited<ReturnType<typeof loadDeal>>);
    const res = await PATCH(req("{}") as never, { params });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("demo deal is read-only");
  });

  it("gives 400 when the body is not JSON", async () => {
    const { db } = fakeDb({ data: [], error: null });
    mockLoadDeal.mockResolvedValue(access(db));
    const res = await PATCH(req(null) as never, { params });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("body must be JSON");
  });

  it("gives 400 when the body is not a valid term edit", async () => {
    const { db } = fakeDb({ data: [], error: null });
    mockLoadDeal.mockResolvedValue(access(db));
    const res = await PATCH(req('{"price":600}') as never, { params });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBeTruthy();
  });

  it("gives 404 for a non-UUID termId without touching the database", async () => {
    const { db, seen } = fakeDb({ data: [], error: null });
    mockLoadDeal.mockResolvedValue(access(db));
    const res = await PATCH(req('{"amount":600}') as never, {
      params: Promise.resolve({ id: dealId, termId: "not-a-uuid" }),
    });
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("term not found");
    expect(seen.tables).toHaveLength(0);
    expect(mockLoadDeal).not.toHaveBeenCalled();
  });

  it("gives 404 when no row matches", async () => {
    const { db } = fakeDb({ data: [], error: null });
    mockLoadDeal.mockResolvedValue(access(db));
    const res = await PATCH(req('{"amount":600}') as never, { params });
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("term not found");
  });

  it("gives 200 with the updated term, and the update sets updated_by creator plus the edited fields", async () => {
    const row = { id: termId, deal_id: dealId, kind: "fee", amount: 600, updated_by: "creator" };
    const { db, seen } = fakeDb({ data: [row], error: null });
    mockLoadDeal.mockResolvedValue(access(db));
    const res = await PATCH(req('{"amount":600,"status":"agreed"}') as never, { params });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; term: typeof row };
    expect(body.ok).toBe(true);
    expect(body.term).toEqual(row);
    expect(mockLoadDeal).toHaveBeenCalledWith(dealId, "write");
    expect(seen.tables).toEqual(["terms"]);
    expect(seen.update).toMatchObject({ amount: 600, status: "agreed", updated_by: "creator" });
    expect(String(seen.update?.updated_at)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
    expect(seen.eqs).toEqual([
      ["id", termId],
      ["deal_id", dealId],
    ]);
  });
});
