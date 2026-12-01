import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextResponse } from "next/server";
import type { ExtractedTerm, ExtractionResult, IlmuConfig, LedgerMessage } from "@/lib/ilmu";

vi.mock("@/lib/dealAccess", () => ({ loadDeal: vi.fn() }));
vi.mock("@/lib/ilmu", () => ({
  extractTerms: vi.fn(),
  draftReply: vi.fn(),
  getIlmuConfig: vi.fn(),
}));

import { loadDeal } from "@/lib/dealAccess";
import { extractTerms, draftReply, getIlmuConfig } from "@/lib/ilmu";
import { POST } from "./route";

const mockLoadDeal = vi.mocked(loadDeal);
const mockExtractTerms = vi.mocked(extractTerms);
const mockDraftReply = vi.mocked(draftReply);
const mockGetIlmuConfig = vi.mocked(getIlmuConfig);

const dealId = "11111111-1111-4111-8111-111111111111";

/** A fake of the admin client's from().select().eq().order().limit() chain. */
function fakeDb(rows: Record<string, Record<string, unknown>[]>) {
  const seen = { tables: [] as string[], orders: [] as Record<string, unknown>[] };
  const db = {
    from: (table: string) => {
      seen.tables.push(table);
      const eq = () => ({
        order: (col: string, opts?: { ascending?: boolean }) => {
          seen.orders.push({ col, ...opts });
          return {
            limit: (n: number) => ({ data: (rows[table] ?? []).slice(0, n), error: null }),
            // awaited directly (no limit): return every row
            then: (resolve: (v: unknown) => unknown) =>
              Promise.resolve({ data: rows[table] ?? [], error: null }).then(resolve),
          };
        },
        // awaited directly (no order): return every row
        then: (resolve: (v: unknown) => unknown) =>
          Promise.resolve({ data: rows[table] ?? [], error: null }).then(resolve),
      });
      return { select: () => ({ eq }) };
    },
  };
  return { db, seen };
}

/** 25 messages, newest first (the fake db returns them in sent_at-descending order). */
function twentyFiveMessages() {
  return Array.from({ length: 25 }, (_, i) => ({
    id: `m-${i}`,
    deal_id: dealId,
    sender: i % 2 === 0 ? "client" : "creator",
    sent_at: `2025-12-01T00:00:00.000Z`,
    body: `message ${24 - i}`,
  }));
}

function access(db: ReturnType<typeof fakeDb>["db"]) {
  return { ok: true, deal: { id: dealId }, userId: "user-1", db } as unknown as Awaited<
    ReturnType<typeof loadDeal>
  >;
}

function req(body: string | null) {
  return { json: body === null ? () => Promise.reject(new Error("not JSON")) : () => Promise.resolve(JSON.parse(body)) };
}

function extraction(terms: ExtractedTerm[]): ExtractionResult {
  return { terms, model: "test-model", droppedByQuoteCheck: 0 };
}

const cfg: IlmuConfig = { apiKey: "test-key", baseUrl: "https://test.example/v1" };

beforeEach(() => {
  mockLoadDeal.mockReset();
  mockExtractTerms.mockReset();
  mockDraftReply.mockReset();
  mockGetIlmuConfig.mockReset();
  mockGetIlmuConfig.mockReturnValue(cfg);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/before-you-reply", () => {
  it("sends only the last 10 messages plus the new one to extractTerms", async () => {
    const { db, seen } = fakeDb({ messages: twentyFiveMessages(), terms: [], rate_cards: [] });
    mockLoadDeal.mockResolvedValue(access(db));
    mockExtractTerms.mockResolvedValue(extraction([]));
    const res = await POST(req('{"dealId":"d","newMessage":"thanks!"}') as never);
    expect(res.status).toBe(200);
    expect(mockExtractTerms).toHaveBeenCalledTimes(1);
    const sent = mockExtractTerms.mock.calls[0][1] as LedgerMessage[];
    expect(sent).toHaveLength(11);
    // the newest 10 in time order, then the new message last
    expect(sent.slice(0, 10).map((m) => m.body)).toEqual(Array.from({ length: 10 }, (_, i) => `message ${15 + i}`));
    expect(sent[10]).toMatchObject({ sender: "client", body: "thanks!" });
    expect(seen.orders).toEqual([{ col: "sent_at", ascending: false }]);
  });

  it("flags a new deliverable: scope change, flags, RM at risk, one draftReply call", async () => {
    const { db } = fakeDb({
      messages: [],
      terms: [{ id: "t-1", kind: "fee", description: "RM500 for 1 XHS video", status: "agreed", amount: 500 }],
      rate_cards: [{ item: "Douyin video", amount: 650 }],
    });
    mockLoadDeal.mockResolvedValue(access(db));
    mockExtractTerms.mockResolvedValue(
      extraction([
        {
          kind: "deliverable",
          description: "one Douyin video",
          quote: "can add one Douyin video",
          status: "proposed",
          amount: null,
          sourceMessageIndex: 0,
          decidedInMessageIndex: null,
          decisionQuote: null,
        },
      ])
    );
    mockDraftReply.mockResolvedValue("Sure — that would be RM650 extra.");
    const res = await POST(req('{"dealId":"d","newMessage":"can add one Douyin video?"}') as never);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.scopeChanged).toBe(true);
    expect(body.moneyAtRisk).toBe(650);
    expect(body.moneyAtRiskLabel).toBe("RM650 of unpaid work");
    expect(body.changes).toEqual([
      { description: "one Douyin video", matchedItem: "Douyin video", amount: 650 },
    ]);
    expect(body.flags).toEqual([
      {
        type: "new_deliverable",
        severity: "scope",
        description: "one Douyin video",
        quote: "can add one Douyin video",
        amount: null,
        previous: null,
      },
    ]);
    expect(body.suggestedReply).toBe("Sure — that would be RM650 extra.");
    expect(mockDraftReply).toHaveBeenCalledTimes(1);
    expect(mockDraftReply).toHaveBeenCalledWith(cfg, "can add one Douyin video?", expect.any(String), "polite");
  });

  it("drafts nothing when the message has no new terms", async () => {
    const { db } = fakeDb({ messages: [], terms: [], rate_cards: [] });
    mockLoadDeal.mockResolvedValue(access(db));
    mockExtractTerms.mockResolvedValue(extraction([]));
    const res = await POST(req('{"dealId":"d","newMessage":"thanks so much!"}') as never);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.scopeChanged).toBe(false);
    expect(body.suggestedReply).toBeNull();
    expect(body.flags).toEqual([]);
    expect(mockDraftReply).not.toHaveBeenCalled();
  });

  it("returns the loadDeal error response as is (403 for the demo deal)", async () => {
    const response = NextResponse.json({ error: "demo deal is read-only" }, { status: 403 });
    mockLoadDeal.mockResolvedValue({ ok: false, response } as unknown as Awaited<ReturnType<typeof loadDeal>>);
    const res = await POST(req('{"dealId":"d","newMessage":"hi"}') as never);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("demo deal is read-only");
    expect(mockExtractTerms).not.toHaveBeenCalled();
  });

  it("gives 400 when dealId or newMessage is missing", async () => {
    for (const bad of ['{"newMessage":"hi"}', '{"dealId":"d"}', "{}"]) {
      const res = await POST(req(bad) as never);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("dealId and newMessage are required");
    }
  });

  it("keeps every existing response field", async () => {
    const { db } = fakeDb({
      messages: [],
      terms: [{ id: "t-1", kind: "fee", description: "RM500 for 1 XHS video", status: "agreed", amount: 500 }],
      rate_cards: [],
    });
    mockLoadDeal.mockResolvedValue(access(db));
    mockExtractTerms.mockResolvedValue(
      extraction([
        {
          kind: "fee",
          description: "RM650 for 1 XHS video",
          quote: "RM650",
          status: "proposed",
          amount: 650,
          sourceMessageIndex: 0,
          decidedInMessageIndex: null,
          decisionQuote: null,
        },
      ])
    );
    mockDraftReply.mockResolvedValue("A draft reply.");
    const res = await POST(req('{"dealId":"d","newMessage":"RM650 ok?"}') as never);
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(
      [
        "scopeChanged",
        "newTerms",
        "moneyAtRisk",
        "moneyAtRiskLabel",
        "changes",
        "droppedByQuoteCheck",
        "flags",
        "suggestedReply",
      ].sort()
    );
    expect(body.newTerms).toEqual([
      { kind: "fee", description: "RM650 for 1 XHS video", status: "proposed", amount: 650 },
    ]);
  });
});
