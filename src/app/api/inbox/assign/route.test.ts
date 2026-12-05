import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("@/lib/supabase", () => ({ currentUserId: vi.fn(), supabaseAdmin: vi.fn() }));
vi.mock("@/lib/ingest/appendToDeal", () => ({ appendToDeal: vi.fn() }));

import { currentUserId, supabaseAdmin } from "@/lib/supabase";
import { appendToDeal } from "@/lib/ingest/appendToDeal";
import { POST } from "./route";

const mockCurrentUserId = vi.mocked(currentUserId);
const mockSupabaseAdmin = vi.mocked(supabaseAdmin);
const mockAppendToDeal = vi.mocked(appendToDeal);

/**
 * A fake admin client covering the assign route's chains:
 * - inbox_items: select().in() -> the items asked for; update().in() -> ok
 * - deals: insert().select().single() -> the new deal
 */
function fakeDb(itemOrItems: Record<string, unknown> | Record<string, unknown>[]) {
  const all: Record<string, unknown>[] = (Array.isArray(itemOrItems) ? itemOrItems : [itemOrItems]).map((i) => ({
    created_at: "2026-12-05T10:00:00.000Z",
    assigned_deal_id: null,
    ...i,
  }));
  const seen = { updatedItemId: null as string | null, updatedIds: [] as string[] };
  const db = {
    from: (table: string) => {
      if (table === "inbox_items") {
        return {
          select: () => ({
            in: (_col: string, ids: string[]) =>
              Promise.resolve({ data: all.filter((i) => ids.includes(i.id as string)), error: null }),
          }),
          update: (u: Record<string, unknown>) => {
            seen.updatedItemId = (u as { assigned_deal_id: string }).assigned_deal_id;
            return {
              in: (_col: string, ids: string[]) => {
                seen.updatedIds = ids;
                return Promise.resolve({ error: null });
              },
            };
          },
        };
      }
      // deals
      return {
        insert: () => ({
          select: () => ({
            single: () => Promise.resolve({ data: { id: "deal-1" }, error: null }),
          }),
        }),
      };
    },
  };
  return { db: db as unknown as SupabaseClient, seen };
}

function req(body: Record<string, unknown>) {
  return { json: () => Promise.resolve(body) } as never;
}

/** the live forwarded chat: 14 WhatsApp-format lines, 6 of them hers */
const FORWARDED_WHATSAPP = [
  "[2026/12/05 10:14] Glow Beauty: hi! we want a XHS post for our launch",
  "[2026/12/05 10:15] Glow Beauty: can you do it?",
  "[2026/12/05 10:16] Me: yes I can",
  "[2026/12/05 10:17] Glow Beauty: budget is 700",
  "[2026/12/05 10:18] Glow Beauty: is that ok?",
  "[2026/12/05 10:20] Me: ok can 750, post by 15 Dec",
  "[2026/12/05 10:21] Glow Beauty: 750 works",
  "[2026/12/05 10:22] Glow Beauty: we need raw files too",
  "[2026/12/05 10:24] Me: raw files +200",
  "[2026/12/05 10:25] Glow Beauty: let me check",
  "[2026/12/05 10:26] Glow Beauty: ok agreed",
  "[2026/12/05 10:27] Me: great, sending the invoice",
  "[2026/12/05 10:28] Me: thanks!",
  "[2026/12/05 10:29] Me: please send by today",
].join("\n");

beforeEach(() => {
  mockCurrentUserId.mockReset().mockResolvedValue("user-1");
  mockAppendToDeal.mockReset().mockResolvedValue({ added: 0, termCount: 0, settled: 0 });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/inbox/assign", () => {
  it("a forwarded WhatsApp-style chat files all 14 messages with 6 of them hers", async () => {
    const { db, seen } = fakeDb({ id: "item-1", user_id: "user-1", kind: "text", masked_text: FORWARDED_WHATSAPP, connection_id: null });
    mockSupabaseAdmin.mockReturnValue(db);
    mockAppendToDeal.mockResolvedValue({ added: 14, termCount: 2, settled: 1 });

    const res = await POST(req({ itemId: "item-1", newDealName: "Glow Beauty launch" }));
    expect(res.status).toBe(200);

    // the WhatsApp parser read the chat, not the plain-text fallback
    const input = mockAppendToDeal.mock.calls[0][1];
    expect(input.messages).toHaveLength(14);
    expect(input.messages.filter((m) => m.sender === "creator")).toHaveLength(6);
    expect(input.messages[5].body).toBe("ok can 750, post by 15 Dec");
    // the client's display name is masked by the append pipeline
    expect(input.names).toContain("Glow Beauty");
    expect(input.source).toEqual({ kind: "note", ref: "item-1" });

    const body = (await res.json()) as Record<string, unknown>;
    expect(body.dealId).toBe("deal-1");
    expect(body.added).toBe(14);
    // a two-sided chat: no warning
    expect(body.warning).toBeNull();
    expect(seen.updatedItemId).toBe("deal-1");
  });

  it("a plain Me:/Client: OCR note still parses as before", async () => {
    const { db } = fakeDb({
      id: "item-2",
      user_id: "user-1",
      kind: "image",
      masked_text: "Me: hi, saw your reel\nClient: can you do one for us? RM800\nMe: ok can",
      connection_id: null,
    });
    mockSupabaseAdmin.mockReturnValue(db);

    const res = await POST(req({ itemId: "item-2", newDealName: "OCR note" }));
    expect(res.status).toBe(200);

    const input = mockAppendToDeal.mock.calls[0][1];
    expect(input.messages).toHaveLength(3);
    expect(input.messages.map((m) => m.sender)).toEqual(["creator", "client", "creator"]);
    expect(input.names).toEqual([]);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.warning).toBeNull();
  });

  it("a single plain sentence becomes one client message", async () => {
    const { db } = fakeDb({ id: "item-3", user_id: "user-1", kind: "text", masked_text: "ok can 750", connection_id: null });
    mockSupabaseAdmin.mockReturnValue(db);

    const res = await POST(req({ itemId: "item-3", newDealName: "X" }));
    expect(res.status).toBe(200);

    const input = mockAppendToDeal.mock.calls[0][1];
    expect(input.messages).toHaveLength(1);
    expect(input.messages[0].sender).toBe("client");
    expect(input.messages[0].body).toBe("ok can 750");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.warning).toBeNull();
  });

  it("warns but still files when a multi-sender chat lands one-sided (display name did not match)", async () => {
    // two client senders, no "Me" lines: the whole chat would read as the client's
    const chat = [
      "[2026/12/05 10:14] Glow Beauty: budget is 700",
      "[2026/12/05 10:15] Alex Lim: we need raw files too",
      "[2026/12/05 10:16] Eugene: ok can, post by 15 Dec",
    ].join("\n");
    const { db } = fakeDb({ id: "item-4", user_id: "user-1", kind: "text", masked_text: chat, connection_id: null });
    mockSupabaseAdmin.mockReturnValue(db);

    const res = await POST(req({ itemId: "item-4", newDealName: "Y" }));
    expect(res.status).toBe(200);
    expect(mockAppendToDeal).toHaveBeenCalledTimes(1);

    const body = (await res.json()) as Record<string, unknown>;
    expect(typeof body.warning).toBe("string");
    expect((body.warning as string).startsWith("None of the messages were recognised as yours")).toBe(true);
  });

  it("gives 404 when the item belongs to someone else", async () => {
    const { db } = fakeDb({ id: "item-9", user_id: "someone-else", kind: "text", masked_text: "hi", connection_id: null });
    mockSupabaseAdmin.mockReturnValue(db);
    const res = await POST(req({ itemId: "item-9", newDealName: "Z" }));
    expect(res.status).toBe(404);
    expect(mockAppendToDeal).not.toHaveBeenCalled();
  });

  it("still files a note whose connection was revoked by a re-scan (5 Dec)", async () => {
    // the assign checks only the item's user_id, never the connection's
    // status: her unassigned notes survive a reconnect
    const { db, seen } = fakeDb({
      id: "item-7",
      user_id: "user-1",
      kind: "text",
      masked_text: "[2026/12/05 11:00] Client: price 500",
      connection_id: "conn-revoked",
    });
    mockSupabaseAdmin.mockReturnValue(db);
    mockAppendToDeal.mockResolvedValue({ added: 1, termCount: 1, settled: 0 });

    const res = await POST(req({ itemId: "item-7", newDealName: "Revoked-note deal" }));
    expect(res.status).toBe(200);
    expect(mockAppendToDeal).toHaveBeenCalledTimes(1);
    expect(seen.updatedItemId).toBe("deal-1");
  });
  it("files one sender's WeChat card together, oldest first, as one append", async () => {
    const { db, seen } = fakeDb([
      { id: "n2", user_id: "user-1", kind: "text", masked_text: "two days ok?", connection_id: "c1", created_at: "2026-12-05T10:02:00.000Z" },
      { id: "n1", user_id: "user-1", kind: "text", masked_text: "how many days do you need", connection_id: "c1", created_at: "2026-12-05T10:01:00.000Z" },
      { id: "n3", user_id: "user-1", kind: "text", masked_text: "can", connection_id: "c1", created_at: "2026-12-05T10:03:00.000Z" },
    ]);
    mockSupabaseAdmin.mockReturnValue(db);
    mockAppendToDeal.mockResolvedValue({ added: 3, termCount: 1, settled: 0 });

    const res = await POST(req({ itemIds: ["n2", "n1", "n3"], newDealName: "Xiao Xuan" }));
    expect(res.status).toBe(200);
    expect(mockAppendToDeal).toHaveBeenCalledTimes(1);

    const input = mockAppendToDeal.mock.calls[0][1];
    expect(input.messages.map((m) => m.body)).toEqual(["how many days do you need", "two days ok?", "can"]);
    // plain notes keep their arrival order in time
    const times = input.messages.map((m) => m.sentAt.getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(input.source).toEqual({ kind: "note", ref: "n1" });

    const body = (await res.json()) as Record<string, unknown>;
    expect(body.filed).toBe(3);
    expect(seen.updatedIds.sort()).toEqual(["n1", "n2", "n3"]);
  });

  it("refuses a card when one of its notes is someone else's (404) or already filed (409)", async () => {
    const theirs = fakeDb([
      { id: "a", user_id: "user-1", kind: "text", masked_text: "hi", connection_id: "c1" },
      { id: "b", user_id: "someone-else", kind: "text", masked_text: "hi", connection_id: "c1" },
    ]);
    mockSupabaseAdmin.mockReturnValue(theirs.db);
    expect((await POST(req({ itemIds: ["a", "b"], newDealName: "Z" }))).status).toBe(404);

    const filed = fakeDb([
      { id: "a", user_id: "user-1", kind: "text", masked_text: "hi", connection_id: "c1" },
      { id: "b", user_id: "user-1", kind: "text", masked_text: "hi", connection_id: "c1", assigned_deal_id: "deal-9" },
    ]);
    mockSupabaseAdmin.mockReturnValue(filed.db);
    expect((await POST(req({ itemIds: ["a", "b"], newDealName: "Z" }))).status).toBe(409);
    expect(mockAppendToDeal).not.toHaveBeenCalled();
  });

  it("needs at least one item id", async () => {
    mockSupabaseAdmin.mockReturnValue(fakeDb([]).db);
    expect((await POST(req({ itemIds: [], newDealName: "Z" }))).status).toBe(400);
  });
});
