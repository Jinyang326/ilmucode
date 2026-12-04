import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { seal } from "../secretBox";
import { syncInstagram, loadInstagramHistory, INSTAGRAM_API_URL } from "./instagram";
import type { ConnectionRow } from "../ingest/syncAll";

/**
 * A fake Graph API over a mocked fetch. Requests are logged by URL so tests
 * can prove the app NEVER asks for the message field on a pending or no
 * conversation. All ids, tokens and names are made up.
 */

const SECRET = Buffer.from(new Uint8Array(32).fill(3)).toString("base64");
const TOKEN = "made-up-system-user-token";
const IG_ACCOUNT = "17800000000000001";
const PEER_ID = "17800000000000002";

type FakeDb = {
  conversations: Record<string, unknown>[];
  connectionsUpdates: Record<string, unknown>[];
  insertedMessages: Record<string, unknown>[];
  insertedTerms: Record<string, unknown>[];
  /** user_settings.prescreen for user-1 */
  prescreen?: boolean;
};

function fakeDb(): { db: unknown; state: FakeDb } {
  const state: FakeDb = {
    conversations: [],
    connectionsUpdates: [],
    insertedMessages: [],
    insertedTerms: [],
  };
  const db = {
    from: (table: string) => {
      const filters: [string, unknown][] = [];
      let singleResult: unknown = null;
      let upsertPending = false;
      const obj: Record<string, unknown> = {
        select: vi.fn(() => obj),
        eq: vi.fn((col: string, val: unknown) => (filters.push([col, val]), obj)),
        not: vi.fn(() => obj),
        order: vi.fn(() => obj),
        limit: vi.fn(() => obj),
        maybeSingle: vi.fn(() => ((singleResult = "maybe"), obj)),
        single: vi.fn(() => ((singleResult = "single"), obj)),
        upsert: vi.fn((row: Record<string, unknown>) => {
          state.conversations.push({ id: `conv-${state.conversations.length + 1}`, ...row });
          // the select right after this upsert returns the row array
          upsertPending = true;
          return obj;
        }),
        update: vi.fn((patch: Record<string, unknown>) => {
          if (table === "connections") state.connectionsUpdates.push(patch);
          return obj;
        }),
        insert: vi.fn((rows: Record<string, unknown> | Record<string, unknown>[]) => {
          const list = Array.isArray(rows) ? rows : [rows];
          if (table === "messages") state.insertedMessages.push(...list);
          if (table === "terms") state.insertedTerms.push(...list);
          return obj;
        }),
      };
      obj.then = (onOk: (v: unknown) => void) => {
        // select results by table and filters
        let data: unknown = null;
        if (table === "connections") {
          const idF = filters.find(([c]) => c === "id");
          data =
            idF && idF[1] === "conn-1"
              ? { id: "conn-1", user_id: "user-1" }
              : { id: "conn-1", user_id: "user-1", provider: "instagram", peer_name: "Brand Person", peer_handle: "brandperson" };
        } else if (table === "conversations") {
          let rows = state.conversations;
          for (const [col, val] of filters) rows = rows.filter((r) => r[col] === val);
          // a select after upsert returns the upserted row as an array
          data = upsertPending || singleResult !== "maybe" ? rows : rows[0] ?? null;
        } else if (table === "messages") {
          data = state.insertedMessages.map((row) => ({ external_id: row.external_id, sender: row.sender, body: row.body }));
        } else if (table === "deals") {
          data = null;
        } else if (table === "user_settings") {
          data = state.prescreen ? { prescreen: true } : null;
        }
        return Promise.resolve({ data, error: null }).then(onOk);
      };
      return obj;
    },
  };
  return { db, state };
}

// the fake Graph API: what each path answers
function graphHandler(scenario: {
  conversations: { id: string; updated_time: string }[];
  messages: { conversationId: string; messages: { id: string; from?: string; to?: string; created_time: string; message?: string }[] }[];
  profiles?: Record<string, { username: string; name: string; is_user_follow_business: boolean; is_business_follow_user: boolean }>;
}): {
  calls: { path: string; params: URLSearchParams }[];
  fetchMock: ReturnType<typeof vi.fn>;
} {
  const calls: { path: string; params: URLSearchParams }[] = [];
  // the ILMU stub from beforeEach: extraction calls fall through to it.
  // Routing is by host, because the ILMU default base path is /v1 and the
  // Graph base path is /v26.0 — both start with "/v".
  const graphHost = new URL(INSTAGRAM_API_URL).host;
  const ilmuFetch = globalThis.fetch as (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.host !== graphHost) return ilmuFetch(input, init);
    // strip the /v26.0 version prefix the real base URL carries
    const path = url.pathname.replace(/^\/v\d+\.\d+/, "");
    calls.push({ path, params: url.searchParams });
    // conversations list
    if (path === `/${IG_ACCOUNT}/conversations`) {
      return json({ data: scenario.conversations });
    }
    // the conversation node: either the newest message (from,to,created_time) or the full list.
    // "message" must be an exact field token, not the substring of "messages"
    const wantsText = /(?:^|,|\{)message(?:,|\}|$)/.test(url.searchParams.get("fields") ?? "");
    const conversationMessages = scenario.messages.find((m) => m.conversationId === path.slice(1));
    if (conversationMessages && wantsText) {
      const sorted = [...conversationMessages.messages].sort((a, b) => b.created_time.localeCompare(a.created_time));
      return json({
        messages: { data: sorted.map((m) => ({ id: m.id, created_time: m.created_time, from: { id: m.from }, message: m.message })) },
      });
    }
    if (conversationMessages) {
      // fields=messages.limit(1){from,to,created_time}: newest one, no message text
      const sorted = [...conversationMessages.messages].sort((a, b) => b.created_time.localeCompare(a.created_time));
      const newest = sorted[0];
      return json({
        messages: { data: [{ id: newest.id, from: { id: newest.from }, to: { data: [{ id: newest.to }] }, created_time: newest.created_time }] },
      });
    }
    // user profile
    const profile = scenario.profiles?.[path.slice(1)];
    if (profile) return json(profile);
    return json({ error: { code: 404, message: "not found in the fake" } }, 404);
  });
  return { calls, fetchMock };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const connection = (): ConnectionRow => ({
  id: "conn-1",
  user_id: "user-1",
  provider: "instagram",
  display_name: "her_account",
  external_account_id: IG_ACCOUNT,
  token_encrypted: seal(TOKEN),
  sync_cursor: null,
  last_synced_at: null,
});

beforeEach(() => {
  process.env.CONNECTION_SECRET = SECRET;
  vi.stubEnv("ILMU_API_KEY", "made-up");
  vi.stubGlobal("fetch", vi.fn(async () => json({ choices: [{ message: { content: '{"terms":[]}' } }] })));
});

afterEach(() => {
  delete process.env.CONNECTION_SECRET;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("syncInstagram", () => {
  it("creates a pending conversation without ever requesting message text", async () => {
    const { db, state } = fakeDb();
    const graph = graphHandler({
      conversations: [{ id: "t-1000000001_1", updated_time: "2026-12-01T10:00:00+0000" }],
      messages: [
        {
          conversationId: "t-1000000001_1",
          messages: [
            { id: "mid-1", from: PEER_ID, to: IG_ACCOUNT, created_time: "2026-12-01T10:00:00+0000", message: "hi, one video for RM500?" },
          ],
        },
      ],
      profiles: {
        [PEER_ID]: { username: "brand_person", name: "Brand Person", is_user_follow_business: false, is_business_follow_user: false },
      },
    });
    // the graph mock replaces the global fetch during the sync
    vi.stubGlobal("fetch", graph.fetchMock);

    const r = await syncInstagram(db as never, connection());
    expect(r.newConversations).toBe(1);
    expect(state.conversations).toHaveLength(1);
    expect(state.conversations[0]).toMatchObject({
      user_id: "user-1",
      connection_id: "conn-1",
      external_id: "t-1000000001_1",
      peer_handle: "brand_person",
      peer_name: "Brand Person",
      peer_follows: false,
      follows_peer: false,
      // consent stays unset in the payload; the column default 'pending' applies in the real db
    });
    // no request asked for the message field ("message" as a token, so
    // "messages" itself does not count)
    const TEXT_FIELD = /(?:^|,|\{)message(?:,|\}|$)/;
    for (const call of graph.calls) {
      const fields = call.params.get("fields") ?? "";
      if (fields.includes("messages")) {
        expect(TEXT_FIELD.test(fields)).toBe(false);
      }
    }
    // the pending-card request asks exactly who/when fields, never the text
    const pendingCardCall = graph.calls.find((c) => c.path === "/t-1000000001_1");
    expect(pendingCardCall).toBeTruthy();
    expect(pendingCardCall!.params.get("fields")).toBe("messages.limit(1){from,to,created_time}");
    expect(TEXT_FIELD.test(pendingCardCall!.params.get("fields") ?? "")).toBe(false);
    // the profile endpoint was called for the peer
    expect(graph.calls.some((c) => c.path === `/${PEER_ID}`)).toBe(true);
    // and last_synced_at was stamped
    expect(state.connectionsUpdates.at(-1)).toMatchObject({ last_synced_at: expect.any(String) });
  });

  it("with the first-message check on: reads their newest message once, stores only the answer", async () => {
    const { db, state } = fakeDb();
    state.prescreen = true;
    // ILMU's answer for the check; the graph mock passes non-graph hosts here
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ choices: [{ message: { content: '{"work":true,"why":"asks about a paid video"}' } }] }))
    );
    const graph = graphHandler({
      conversations: [{ id: "t-1000000001_1", updated_time: "2026-12-01T10:00:00+0000" }],
      messages: [
        {
          conversationId: "t-1000000001_1",
          messages: [
            { id: "mid-1", from: PEER_ID, to: IG_ACCOUNT, created_time: "2026-12-01T10:00:00+0000", message: "hi, one video for RM500?" },
          ],
        },
      ],
      profiles: {
        [PEER_ID]: { username: "glow_pr_agency", name: "Glow PR", is_user_follow_business: false, is_business_follow_user: false },
      },
    });
    vi.stubGlobal("fetch", graph.fetchMock);

    await syncInstagram(db as never, connection());
    // the check asked for at most 5 messages' sender and text
    expect(graph.calls.some((c) => c.params.get("fields") === "messages.limit(5){from,message}")).toBe(true);
    expect(state.conversations[0]).toMatchObject({
      prescreen_work: true,
      prescreen_reason: "asks about a paid video",
      peer_keywords: ["agency", "pr"],
    });
    // nothing from the chat is stored before a yes
    expect(state.insertedMessages).toHaveLength(0);
  });

  it("with the check off (the default) no text is requested", async () => {
    const { db } = fakeDb();
    const graph = graphHandler({
      conversations: [{ id: "t-1000000001_1", updated_time: "2026-12-01T10:00:00+0000" }],
      messages: [
        {
          conversationId: "t-1000000001_1",
          messages: [{ id: "mid-1", from: PEER_ID, to: IG_ACCOUNT, created_time: "2026-12-01T10:00:00+0000", message: "hi" }],
        },
      ],
      profiles: { [PEER_ID]: { username: "someone", name: "Someone", is_user_follow_business: true, is_business_follow_user: true } },
    });
    vi.stubGlobal("fetch", graph.fetchMock);
    await syncInstagram(db as never, connection());
    const TEXT_FIELD = /(?:^|,|\{)message(?:,|\}|$)/;
    expect(graph.calls.some((c) => TEXT_FIELD.test(c.params.get("fields") ?? ""))).toBe(false);
  });

  it("appends messages with the right senders when consent is yes", async () => {
    const { db, state } = fakeDb();
    state.conversations.push({
      id: "conv-1",
      user_id: "user-1",
      connection_id: "conn-1",
      external_id: "t-1000000001_1",
      consent: "yes",
      deal_id: "deal-1",
      peer_name: "Brand Person",
      peer_handle: "brandperson",
    });
    const graph = graphHandler({
      conversations: [{ id: "t-1000000001_1", updated_time: "2026-12-01T11:00:00+0000" }],
      messages: [
        {
          conversationId: "t-1000000001_1",
          messages: [
            { id: "mid-1", from: PEER_ID, to: IG_ACCOUNT, created_time: "2026-12-01T10:00:00+0000", message: "hi, one video for RM500?" },
            { id: "mid-2", from: IG_ACCOUNT, to: PEER_ID, created_time: "2026-12-01T10:30:00+0000", message: "ok can" },
          ],
        },
      ],
    });
    vi.stubGlobal("fetch", graph.fetchMock);

    const r = await syncInstagram(db as never, connection());
    expect(r.newMessages).toBeGreaterThanOrEqual(1);
    // both messages stored, mapped by sender: from her account = creator
    expect(state.insertedMessages).toHaveLength(2);
    const byExternal = Object.fromEntries(state.insertedMessages.map((m) => [m.external_id, m]));
    expect(byExternal["mid-1"]).toMatchObject({ sender: "client" });
    expect(byExternal["mid-2"]).toMatchObject({ sender: "creator" });
  });

  it("a second sync adds only new messages", async () => {
    const { db, state } = fakeDb();
    state.conversations.push({
      id: "conv-1",
      user_id: "user-1",
      connection_id: "conn-1",
      external_id: "t-1000000001_1",
      consent: "yes",
      deal_id: "deal-1",
      peer_name: "Brand Person",
      peer_handle: "brandperson",
    });
    const graph = graphHandler({
      conversations: [{ id: "t-1000000001_1", updated_time: "2026-12-01T11:00:00+0000" }],
      messages: [
        {
          conversationId: "t-1000000001_1",
          messages: [
            { id: "mid-1", from: PEER_ID, to: IG_ACCOUNT, created_time: "2026-12-01T10:00:00+0000", message: "hi" },
            { id: "mid-2", from: PEER_ID, to: IG_ACCOUNT, created_time: "2026-12-01T11:00:00+0000", message: "RM500 ok?" },
          ],
        },
      ],
    });
    vi.stubGlobal("fetch", graph.fetchMock);

    // first sync: both messages are new (the count is of messages, not conversations)
    const first = await syncInstagram(db as never, connection());
    expect(first.newMessages).toBe(2);
    expect(state.insertedMessages).toHaveLength(2);

    // second sync: mid-2 already has row-external_id stored → appendToDeal skips it
    state.insertedMessages.push({ id: "db-2", external_id: "mid-2", deal_id: "deal-1", sender: "client", sent_at: "2026-12-01T11:00:00Z", body: "RM500 ok?" });
    const before = state.insertedMessages.filter((m) => m.id?.toString().startsWith("db")).length;
    const second = await syncInstagram(db as never, { ...connection(), last_synced_at: new Date("2026-12-01T11:00:00Z").toISOString() });
    // the conversation list stops at one not updated since last_synced_at
    expect(second).toMatchObject({ newConversations: 0 });
    const after = state.insertedMessages.filter((m) => m.id?.toString().startsWith("db")).length;
    expect(after).toBe(before);
  });

  it("stops listing at conversations not updated since last_synced_at", async () => {
    const { db, state } = fakeDb();
    const graph = graphHandler({
      conversations: [
        { id: "t-1000000001_1", updated_time: "2026-12-01T10:00:00+0000" },
        { id: "t-1000000001_2", updated_time: "2026-11-01T10:00:00+0000" },
      ],
      messages: [
        { conversationId: "t-1000000001_1", messages: [{ id: "mid-1", from: PEER_ID, to: IG_ACCOUNT, created_time: "2026-12-01T10:00:00+0000", message: "new" }] },
        { conversationId: "t-1000000001_2", messages: [{ id: "mid-9", from: PEER_ID, to: IG_ACCOUNT, created_time: "2026-11-01T10:00:00+0000", message: "old" }] },
      ],
      profiles: { [PEER_ID]: { username: "brand_person", name: "Brand Person", is_user_follow_business: false, is_business_follow_user: false } },
    });
    vi.stubGlobal("fetch", graph.fetchMock);

    const r = await syncInstagram(db as never, {
      ...connection(),
      last_synced_at: new Date("2026-11-15T00:00:00Z").toISOString(),
    });
    // only the newer conversation is looked at; the older one is never fetched
    expect(graph.calls.filter((c) => c.path === "/t-1000000001_1")).toHaveLength(1);
    expect(graph.calls.filter((c) => c.path === "/t-1000000001_2")).toHaveLength(0);
    expect(state.conversations).toHaveLength(1);
    expect(state.conversations[0]).toMatchObject({ external_id: "t-1000000001_1" });
    expect(r.newConversations).toBe(1);
  });

  it("picks the other person as the peer when her own reply is the newest message", async () => {
    const { db, state } = fakeDb();
    const graph = graphHandler({
      conversations: [{ id: "t-1000000001_3", updated_time: "2026-12-01T12:00:00+0000" }],
      messages: [
        {
          conversationId: "t-1000000001_3",
          // newest message (only one) is FROM her account TO the peer
          messages: [{ id: "mid-5", from: IG_ACCOUNT, to: PEER_ID, created_time: "2026-12-01T12:00:00+0000", message: "sure, I can do it" }],
        },
      ],
      profiles: {
        [PEER_ID]: { username: "brand_person", name: "Brand Person", is_user_follow_business: false, is_business_follow_user: false },
      },
    });
    vi.stubGlobal("fetch", graph.fetchMock);

    const r = await syncInstagram(db as never, connection());
    expect(r.newConversations).toBe(1);
    // the card's peer is the other person, not her own account
    expect(state.conversations[0]).toMatchObject({ peer_handle: "brand_person", peer_name: "Brand Person" });
    // the profile endpoint was called for the peer, not for her account
    expect(graph.calls.some((c) => c.path === `/${PEER_ID}`)).toBe(true);
    expect(graph.calls.some((c) => c.path === `/${IG_ACCOUNT}` && c.params.get("fields")?.includes("is_user_follow_business"))).toBe(false);
  });

  it("marks the connection error when the Graph API returns code 190", async () => {
    const { db, state } = fakeDb();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ error: { code: 190, message: "token expired" } }, 401))
    );
    const err = await syncInstagram(db as never, connection()).catch((e) => e);
    expect(err.message).toContain("190");
    expect(state.connectionsUpdates).toContainEqual({ status: "error" });
  });
});

describe("loadInstagramHistory", () => {
  it("returns messages in chronological order with the right senders", async () => {
    const { db } = fakeDb();
    const graph = graphHandler({
      conversations: [],
      messages: [
        {
          conversationId: "t-1000000001_1",
          messages: [
            { id: "mid-2", from: IG_ACCOUNT, to: PEER_ID, created_time: "2026-12-01T10:30:00+0000", message: "ok can" },
            { id: "mid-1", from: PEER_ID, to: IG_ACCOUNT, created_time: "2026-12-01T10:00:00+0000", message: "RM500 for a video?" },
          ],
        },
      ],
    });
    vi.stubGlobal("fetch", graph.fetchMock);

    const messages = await loadInstagramHistory(db as never, {
      connectionId: "conn-1",
      token: seal(TOKEN),
      igAccountId: IG_ACCOUNT,
      conversationExternalId: "t-1000000001_1",
    });
    expect(messages.map((m) => m.externalId)).toEqual(["mid-1", "mid-2"]);
    expect(messages[0]).toMatchObject({ sender: "client", body: "RM500 for a video?" });
    expect(messages[1]).toMatchObject({ sender: "creator", body: "ok can" });
  });

  it("asks for the message field only through this loader (a yes conversation)", async () => {
    const { db } = fakeDb();
    const graph = graphHandler({
      conversations: [],
      messages: [
        { conversationId: "t-1", messages: [{ id: "mid-1", from: PEER_ID, to: IG_ACCOUNT, created_time: "2026-12-01T10:00:00+0000", message: "hello" }] },
      ],
    });
    vi.stubGlobal("fetch", graph.fetchMock);
    await loadInstagramHistory(db as never, {
      connectionId: "conn-1",
      token: seal(TOKEN),
      igAccountId: IG_ACCOUNT,
      conversationExternalId: "t-1",
    });
    const fields = graph.calls[0].params.get("fields") ?? "";
    expect(fields).toContain("message");
    expect(fields).toContain("from");
    expect(INSTAGRAM_API_URL).toBe("https://graph.facebook.com/v26.0");
  });
});
