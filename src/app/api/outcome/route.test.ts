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
    insertedOutcomes: [] as Record<string, unknown>[],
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
              return { error: null };
            },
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

  it("returns the loadDeal error response as is", async () => {
    const response = NextResponse.json({ error: "demo deal is read-only" }, { status: 403 });
    mockLoadDeal.mockResolvedValue({ ok: false, response } as unknown as Awaited<ReturnType<typeof loadDeal>>);
    const res = await POST(
      req({ dealId, flagKind: "new_deliverable", amountAtRisk: 300, outcome: "accepted" })
    );
    expect(res.status).toBe(403);
  });
});
