import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextResponse } from "next/server";

vi.mock("@/lib/dealAccess", () => ({ loadDeal: vi.fn() }));

import { loadDeal } from "@/lib/dealAccess";
import { POST } from "./route";

const mockLoadDeal = vi.mocked(loadDeal);

const dealId = "11111111-1111-4111-8111-111111111111";

/**
 * A fake admin client covering the outcome route's chains:
 * - terms: select().eq() -> rows; update().in() -> the updated rows
 * - outcome_log: insert() -> one row; select().eq() -> rows
 */
function fakeDb(termRows: Record<string, unknown>[], outcomeRows: Record<string, unknown>[] = []) {
  const seen = {
    updatedIds: null as string[] | null,
    update: null as Record<string, unknown> | null,
    updates: [] as { update: Record<string, unknown>; ids: string[] }[],
    insertedOutcomes: [] as Record<string, unknown>[],
    insertedTerms: [] as Record<string, unknown>[],
  };
  const db = {
    from: (table: string) => {
      if (table === "outcome_log") {
        return {
          insert: (row: Record<string, unknown>) => {
            seen.insertedOutcomes.push(row);
            return { error: null, then: (res: (v: unknown) => unknown) => Promise.resolve({ data: [row], error: null }).then(res), select: () => ({ data: [row], error: null }) };
          },
          select: () => ({
            eq: () => Promise.resolve({ data: outcomeRows, error: null }),
          }),
        };
      }
      // terms
      return {
        select: () => ({
          eq: () => Promise.resolve({ data: termRows, error: null }),
        }),
        update: (u: Record<string, unknown>) => {
          seen.update = u;
          return {
            in: (_col: string, ids: string[]) => {
              seen.updatedIds = ids;
              seen.updates.push({ update: u, ids });
              return { error: null };
            },
          };
        },
        insert: (rows: Record<string, unknown>[]) => {
          seen.insertedTerms.push(...rows);
          return Promise.resolve({ error: null });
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

function req(body: Record<string, unknown>) {
  return { json: () => Promise.resolve(body) } as never;
}

beforeEach(() => {
  mockLoadDeal.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/outcome", () => {
  it("termIds given settles exactly that id, not a similar-sounding ask", async () => {
    // two open asks: the banner resolves the TikTok one only; the Douyin row
    // sounds similar enough that a description match would catch it too
    const terms = [
      { id: "t-tiktok", kind: "deliverable", description: "1 extra TikTok video", status: "proposed", created_at: "2026-12-01T10:00:00Z" },
      { id: "t-douyin", kind: "deliverable", description: "1 extra Douyin video", status: "proposed", created_at: "2026-12-01T10:01:00Z" },
    ];
    const { db, seen } = fakeDb(terms);
    mockLoadDeal.mockResolvedValue(access(db));

    const res = await POST(
      req({
        dealId,
        flagKind: "new_deliverable",
        amountAtRisk: 300,
        outcome: "pushed_back",
        termIds: ["t-tiktok"],
      })
    );
    expect(res.status).toBe(200);
    expect(seen.updatedIds).toEqual(["t-tiktok"]);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.settled).toBe(1);
  });

  it("termIds ignores ids that are not open terms of the deal", async () => {
    const terms = [
      { id: "t-open", kind: "deliverable", description: "1 extra TikTok video", status: "proposed", created_at: "2026-12-01T10:00:00Z" },
      { id: "t-agreed", kind: "deliverable", description: "raw files", status: "agreed", created_at: "2026-12-01T09:00:00Z" },
    ];
    const { db, seen } = fakeDb(terms);
    mockLoadDeal.mockResolvedValue(access(db));
    const res = await POST(
      req({
        dealId,
        flagKind: "new_deliverable",
        amountAtRisk: 300,
        outcome: "accepted",
        termIds: ["t-open", "t-agreed", "t-missing"],
      })
    );
    expect(res.status).toBe(200);
    expect(seen.updatedIds).toEqual(["t-open"]);
  });

  it("without termIds the description match still works (before-you-reply flow)", async () => {
    const terms = [
      { id: "t-open", kind: "deliverable", description: "1 extra TikTok video", status: "proposed", created_at: "2026-12-01T10:00:00Z" },
    ];
    const { db, seen } = fakeDb(terms);
    mockLoadDeal.mockResolvedValue(access(db));
    const res = await POST(
      req({
        dealId,
        flagKind: "new_deliverable",
        amountAtRisk: 300,
        outcome: "pushed_back",
        termDescriptions: ["1 extra TikTok video"],
      })
    );
    expect(res.status).toBe(200);
    expect(seen.updatedIds).toEqual(["t-open"]);
    expect((seen.update as Record<string, unknown>).status).toBe("rejected");
  });

  it("gives 400 when the body misses required fields", async () => {
    const { db } = fakeDb([]);
    mockLoadDeal.mockResolvedValue(access(db));
    const res = await POST(req({ dealId }) as never);
    expect(res.status).toBe(400);
  });

  it("re_priced without a new price is refused before anything is written", async () => {
    const terms = [
      { id: "t-story", kind: "deliverable", description: "1 extra story", status: "proposed", created_at: "2026-12-01T10:00:00Z" },
    ];
    const { db, seen } = fakeDb(terms);
    mockLoadDeal.mockResolvedValue(access(db));
    const res = await POST(
      req({ dealId, flagKind: "new_deliverable", amountAtRisk: 0, outcome: "re_priced", termIds: ["t-story"] })
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("A new price is required.");
    expect(seen.insertedOutcomes).toHaveLength(0);
    expect(seen.updates).toHaveLength(0);
    expect(seen.insertedTerms).toHaveLength(0);
  });

  it("re_priced on an open fee ask sets its amount and agrees it, with no extra row", async () => {
    const terms = [
      { id: "t-fee", kind: "fee", description: "RM800 for 1 reel", status: "proposed", created_at: "2026-12-01T10:00:00Z" },
    ];
    const { db, seen } = fakeDb(terms);
    mockLoadDeal.mockResolvedValue(access(db));
    const res = await POST(
      req({ dealId, flagKind: "fee_change", amountAtRisk: 900, outcome: "re_priced", newPrice: 900, termIds: ["t-fee"] })
    );
    expect(res.status).toBe(200);
    expect(seen.updates).toHaveLength(1);
    expect(seen.updates[0].ids).toEqual(["t-fee"]);
    expect(seen.updates[0].update).toMatchObject({ status: "agreed", amount: 900, updated_by: "creator" });
    expect(seen.insertedTerms).toHaveLength(0);
  });

  it("re_priced on another kind of ask agrees it and adds one agreed add-on fee row at the new price", async () => {
    const terms = [
      {
        id: "t-story",
        kind: "deliverable",
        description: "1 extra story added for free",
        status: "proposed",
        created_at: "2026-12-01T10:00:00Z",
        quote: "Can you also add 1 extra story for free?",
        source_message_id: "m-5",
      },
    ];
    const { db, seen } = fakeDb(terms);
    mockLoadDeal.mockResolvedValue(access(db));
    const res = await POST(
      req({ dealId, flagKind: "new_deliverable", amountAtRisk: 150, outcome: "re_priced", newPrice: 150, termIds: ["t-story"] })
    );
    expect(res.status).toBe(200);
    expect(seen.updates).toHaveLength(1);
    expect(seen.updates[0].ids).toEqual(["t-story"]);
    expect(seen.updates[0].update).toMatchObject({ status: "agreed" });
    expect(seen.updates[0].update).not.toHaveProperty("amount");
    expect(seen.insertedTerms).toEqual([
      {
        deal_id: dealId,
        kind: "fee",
        addon: true,
        status: "agreed",
        amount: 150,
        description: "1 extra story added for free (re-priced)",
        quote: "Can you also add 1 extra story for free?",
        source_message_id: "m-5",
        updated_by: "creator",
      },
    ]);
    expect(((await res.json()) as { settled: number }).settled).toBe(1);
  });

  it("re_priced a second time on the same (now agreed) ask settles nothing and adds no row", async () => {
    const terms = [
      { id: "t-story", kind: "deliverable", description: "1 extra story added for free", status: "agreed", created_at: "2026-12-01T10:00:00Z" },
    ];
    const { db, seen } = fakeDb(terms);
    mockLoadDeal.mockResolvedValue(access(db));
    const res = await POST(
      req({ dealId, flagKind: "new_deliverable", amountAtRisk: 150, outcome: "re_priced", newPrice: 150, termIds: ["t-story"] })
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { settled: number }).settled).toBe(0);
    expect(seen.updates).toHaveLength(0);
    expect(seen.insertedTerms).toHaveLength(0);
  });

  it("returns the loadDeal error response as is", async () => {
    const response = NextResponse.json({ error: "demo deal is read-only" }, { status: 403 });
    mockLoadDeal.mockResolvedValue({ ok: false, response } as unknown as Awaited<ReturnType<typeof loadDeal>>);
    const res = await POST(
      req({ dealId, flagKind: "new_deliverable", amountAtRisk: 300, outcome: "accepted" })
    );
    expect(res.status).toBe(403);
  });
});
