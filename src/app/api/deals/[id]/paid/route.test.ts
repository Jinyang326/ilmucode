import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextResponse } from "next/server";

vi.mock("@/lib/dealAccess", () => ({ loadDeal: vi.fn() }));
vi.mock("@/lib/supabase", async () => {
  const actual = await vi.importActual<typeof import("@/lib/supabase")>("@/lib/supabase");
  return { ...actual, currentUserId: vi.fn(async () => "user-1"), supabaseAdmin: actual.supabaseAdmin };
});

import { loadDeal } from "@/lib/dealAccess";
import { POST } from "./route";

const mockLoadDeal = vi.mocked(loadDeal);

const dealId = "11111111-1111-4111-8111-111111111111";

/**
 * A fake admin client covering the paid route's chains:
 * - terms: select().eq() -> the rows the price is computed from
 * - deals: update().eq() -> ok, or an error naming paid_amount (0011 missing)
 */
function fakeDb(termRows: Record<string, unknown>[], updateError: string | null = null) {
  const seen = {
    updates: [] as Record<string, unknown>[],
    termQueries: [] as string[],
  };
  // the first deals.update fails with updateError (as a PostgrestError-shaped
  // object); a retry after it succeeds, like the real 0011 fallback
  let updateCalls = 0;
  const db = {
    from: (table: string) => {
      if (table === "terms") {
        return {
          select: () => {
            seen.termQueries.push(table);
            return {
              eq: async () => ({ data: termRows, error: null }),
            };
          },
        };
      }
      return {
        update: (u: Record<string, unknown>) => {
          seen.updates.push(u);
          updateCalls++;
          const error = updateCalls === 1 && updateError ? { message: updateError } : null;
          return {
            eq: async () => ({ error }),
          };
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

const params = Promise.resolve({ id: dealId });

beforeEach(() => {
  mockLoadDeal.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

/** one current fee row: main fee RM450, addon column present or absent */
function feeRow(over: Record<string, unknown> = {}) {
  return {
    id: "t-fee",
    deal_id: dealId,
    kind: "fee",
    description: "RM450 fee",
    quote: "RM450",
    status: "agreed",
    amount: 450,
    addon: false,
    created_at: "2026-12-01T10:00:00Z",
    messages: { sent_at: "2026-12-01T10:00:00Z" },
    ...over,
  };
}

describe("POST /api/deals/:id/paid", () => {
  it("returns the loadDeal error response as is (403 for the demo deal)", async () => {
    const response = NextResponse.json({ error: "demo deal is read-only" }, { status: 403 });
    mockLoadDeal.mockResolvedValue({ ok: false, response } as unknown as Awaited<ReturnType<typeof loadDeal>>);
    const res = await POST(req('{"paid":true}') as never, { params });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("demo deal is read-only");
  });

  it("gives 400 when the body is not JSON", async () => {
    const { db } = fakeDb([]);
    mockLoadDeal.mockResolvedValue(access(db));
    const res = await POST(req(null) as never, { params });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("body must be JSON");
  });

  it("gives 400 when paid is missing", async () => {
    const { db } = fakeDb([]);
    mockLoadDeal.mockResolvedValue(access(db));
    const res = await POST(req("{}") as never, { params });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("paid (true or false) is required");
  });

  it("refuses a deal with no price: 400, nothing stored", async () => {
    const { db, seen } = fakeDb([]);
    mockLoadDeal.mockResolvedValue(access(db));
    const res = await POST(req('{"paid":true}') as never, { params });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("No price to mark as paid");
    expect(seen.updates).toHaveLength(0);
  });

  it("refuses a fee row whose amount is null, the screenshot case", async () => {
    const { db, seen } = fakeDb([feeRow({ amount: null })]);
    mockLoadDeal.mockResolvedValue(access(db));
    const res = await POST(req('{"paid":true}') as never, { params });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("No price to mark as paid");
    expect(seen.updates).toHaveLength(0);
  });

  it("paid:true stores the server-computed amount (total = main fee + agreed add-ons)", async () => {
    const rows = [
      feeRow({ amount: 450 }),
      feeRow({
        id: "t-addon",
        description: "RM150 for the extra story",
        quote: "RM150",
        amount: 150,
        addon: true,
        status: "agreed",
        messages: { sent_at: "2026-12-02T10:00:00Z" },
        created_at: "2026-12-02T10:00:00Z",
      }),
    ];
    const { db, seen } = fakeDb(rows);
    mockLoadDeal.mockResolvedValue(access(db));
    const res = await POST(req('{"paid":true}') as never, { params });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { paidAt: string; paidAmount: number | null };
    expect(body.paidAmount).toBe(600);
    expect(body.paidAt).toBeTruthy();
    expect(seen.updates).toHaveLength(1);
    expect(seen.updates[0]).toMatchObject({ paid_amount: 600 });
    expect(seen.updates[0].paid_at).toBeTruthy();
  });

  it("the amount comes from the CURRENT fee row only, not a superseded one", async () => {
    // RM300 was first, RM450 re-negotiated later: the price is RM450
    const rows = [
      feeRow({ id: "t-300", amount: 300, created_at: "2026-12-01T09:00:00Z", messages: { sent_at: "2026-12-01T09:00:00Z" } }),
      feeRow({ id: "t-450", amount: 450, created_at: "2026-12-01T10:00:00Z", messages: { sent_at: "2026-12-01T10:00:00Z" } }),
    ];
    const { db, seen } = fakeDb(rows);
    mockLoadDeal.mockResolvedValue(access(db));
    const res = await POST(req('{"paid":true}') as never, { params });
    expect(res.status).toBe(200);
    expect((await res.json()).paidAmount).toBe(450);
    expect(seen.updates[0]).toMatchObject({ paid_amount: 450 });
  });

  it("falls back to paid_at only when the update fails on paid_amount (0011 missing)", async () => {
    const { db, seen } = fakeDb([feeRow()], 'column "deals.paid_amount" does not exist');
    mockLoadDeal.mockResolvedValue(access(db));
    const res = await POST(req('{"paid":true}') as never, { params });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { paidAt: string; paidAmount: number | null };
    expect(body.paidAmount).toBe(450); // still computed and returned
    expect(seen.updates).toHaveLength(2);
    expect(seen.updates[0]).toMatchObject({ paid_amount: 450 });
    expect(seen.updates[1]).not.toHaveProperty("paid_amount");
    expect(seen.updates[1].paid_at).toBeTruthy();
  });

  it("paid:false clears paid_at and paid_amount, reading no terms", async () => {
    const { db, seen } = fakeDb([]);
    mockLoadDeal.mockResolvedValue(access(db));
    const res = await POST(req('{"paid":false}') as never, { params });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { paidAt: string | null; paidAmount: number | null };
    expect(body.paidAt).toBeNull();
    expect(body.paidAmount).toBeNull();
    expect(seen.termQueries).toHaveLength(0);
    expect(seen.updates).toHaveLength(1);
    expect(seen.updates[0]).toMatchObject({ paid_at: null, paid_amount: null });
  });

  it("paid:false also falls back when paid_amount is missing (0011)", async () => {
    const { db, seen } = fakeDb([], 'column "deals.paid_amount" does not exist');
    mockLoadDeal.mockResolvedValue(access(db));
    const res = await POST(req('{"paid":false}') as never, { params });
    expect(res.status).toBe(200);
    expect(seen.updates).toHaveLength(2);
    expect(seen.updates[1]).not.toHaveProperty("paid_amount");
    expect(seen.updates[1].paid_at).toBeNull();
  });

  it("a paid_amount-free update error on some other column is a 500", async () => {
    const { db } = fakeDb([feeRow()], "some other failure");
    mockLoadDeal.mockResolvedValue(access(db));
    const res = await POST(req('{"paid":true}') as never, { params });
    expect(res.status).toBe(500);
  });
});
