import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHmac } from "node:crypto";
import {
  createWhatsAppSetupLink,
  verifyWebhookSignature,
  parseWebhookEvents,
  messageText,
  loadWhatsAppHistory,
} from "./kapso";
import { handleKapsoEvent } from "./kapsoEvents";

/**
 * Kapso unit tests over a mocked fetch and a fake db. All ids, tokens,
 * phones and names are made up; no real Kapso or Meta values appear.
 */

const SECRET = "made-up-webhook-secret";
const KAPSO_KEY = "made-up-kapso-key";

// a fake db with in-memory connections and conversations
function fakeDb(opts: {
  connections?: Record<string, unknown>[];
  conversations?: Record<string, unknown>[];
}) {
  const connections = opts.connections ?? [];
  const conversations = opts.conversations ?? [];
  const insertedMessages: Record<string, unknown>[] = [];
  const insertedTerms: Record<string, unknown>[] = [];
  const db = {
    from: (table: string) => {
      const filters: [string, unknown][] = [];
      let pending: { data: unknown } | null = null;
      let pendingUpdate: { table: string; patch: Record<string, unknown> } | null = null;
      let unwrap = false;
      const obj: Record<string, unknown> = {
        select: vi.fn(() => obj),
        eq: vi.fn((col: string, val: unknown) => (filters.push([col, val]), obj)),
        is: vi.fn((col: string, val: unknown) => (filters.push([col, val]), obj)),
        not: vi.fn(() => obj),
        order: vi.fn(() => obj),
        limit: vi.fn(() => obj),
        maybeSingle: vi.fn(() => ((unwrap = true), obj)),
        single: vi.fn(() => ((unwrap = true), obj)),
        insert: vi.fn((rows: Record<string, unknown> | Record<string, unknown>[]) => {
          const list = Array.isArray(rows) ? rows : [rows];
          if (table === "messages") insertedMessages.push(...list);
          if (table === "terms") insertedTerms.push(...list);
          if (table === "conversations") conversations.push({ id: `conv-${conversations.length + 1}`, ...list[0] });
          if (table === "connections") connections.push({ id: `conn-${connections.length + 1}`, ...list[0] });
          pending = { data: list };
          return obj;
        }),
        update: vi.fn((patch: Record<string, unknown>) => {
          pendingUpdate = { table, patch };
          pending = null;
          return obj;
        }),
        upsert: vi.fn((row: Record<string, unknown>) => {
          const key = `${row.connection_id}|${row.external_id}`;
          const existing = conversations.find((c) => `${c.connection_id}|${c.external_id}` === key);
          if (existing) {
            if (existing.consent === "yes" || existing.consent === "no") {
              const keep = { consent: existing.consent, deal_id: existing.deal_id };
              Object.assign(existing, row, keep);
            } else {
              Object.assign(existing, row);
            }
            pending = { data: [existing] };
          } else {
            const created = { id: `conv-${conversations.length + 1}`, ...row };
            conversations.push(created);
            pending = { data: [created] };
          }
          return obj;
        }),
        then: (onOk: (v: unknown) => void) => {
          if (pendingUpdate) {
            // apply the patch to rows matched by the current filters
            if (pendingUpdate.table === "conversations" || pendingUpdate.table === "connections") {
              const rows = pendingUpdate.table === "conversations" ? conversations : connections;
              const matched = rows.filter((r) =>
                filters.every(([col, val]) => (val === null ? r[col] == null : r[col] === val))
              );
              for (const row of matched) Object.assign(row, pendingUpdate.patch);
            }
            pendingUpdate = null;
          }
          const rows = pending ? pending.data : selectRows(table, filters);
          const data = unwrap ? (Array.isArray(rows) ? rows[0] ?? null : rows) : rows;
          return Promise.resolve({ data, error: null }).then(onOk);
        },
      };
      const selectRows = (t: string, f: [string, unknown][]) => {
        if (t === "connections") {
          const rows = connections.filter((r) => f.every(([col, val]) => r[col] === val));
          return rows[0] ?? null;
        }
        if (t === "conversations") {
          const rows = conversations.filter((r) => f.every(([col, val]) => r[col] === val));
          return rows[0] ?? null;
        }
        if (t === "messages") return insertedMessages.map((m) => ({ external_id: m.external_id }));
        return null;
      };
      return obj;
    },
  };
  return { db, connections, conversations, insertedMessages, insertedTerms };
}

beforeEach(() => {
  process.env.KAPSO_WEBHOOK_SECRET = SECRET;
  process.env.KAPSO_API_KEY = KAPSO_KEY;
  process.env.APP_BASE_URL = "https://made-up.example";
  vi.stubEnv("ILMU_API_KEY", "made-up");
  vi.stubGlobal("fetch", vi.fn(async () => new Response('{"choices":[{"message":{"content":"{\\"terms\\":[]}"}}]}', { status: 200 })));
});

afterEach(() => {
  delete process.env.KAPSO_WEBHOOK_SECRET;
  delete process.env.KAPSO_API_KEY;
  delete process.env.APP_BASE_URL;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const sign = (raw: string) => createHmac("sha256", SECRET).update(raw).digest("hex");

describe("verifyWebhookSignature", () => {
  it("accepts a correct signature", () => {
    expect(verifyWebhookSignature("{}", sign("{}"))).toBe(true);
  });
  it("rejects a bad signature", () => {
    expect(verifyWebhookSignature("{}", createHmac("sha256", "wrong").update("{}").digest("hex"))).toBe(false);
  });
  it("rejects a missing header or unset secret", () => {
    expect(verifyWebhookSignature("{}", null)).toBe(false);
    delete process.env.KAPSO_WEBHOOK_SECRET;
    expect(verifyWebhookSignature("{}", "a")).toBe(false);
  });
});

describe("parseWebhookEvents", () => {
  it("wraps a single event payload", () => {
    const events = parseWebhookEvents("whatsapp.message.received", { phone_number_id: "pn-1" });
    expect(events).toEqual([{ event: "whatsapp.message.received", payload: { phone_number_id: "pn-1" } }]);
  });
  it("unwraps a batch envelope", () => {
    const events = parseWebhookEvents("whatsapp.message.received", {
      type: "whatsapp.message.received",
      batch: true,
      data: [{ phone_number_id: "pn-1" }, { phone_number_id: "pn-2" }],
    });
    expect(events).toHaveLength(2);
    expect(events[1].payload.phone_number_id).toBe("pn-2");
  });
  it("returns nothing without an event name", () => {
    expect(parseWebhookEvents(null, {})).toEqual([]);
  });
});

describe("messageText", () => {
  it("takes text.body first, kapso.content as fallback", () => {
    expect(messageText({ text: { body: "hi" }, kapso: { content: "other" } })).toBe("hi");
    expect(messageText({ kapso: { content: "fallback" } })).toBe("fallback");
    expect(messageText({})).toBeNull();
  });
});

describe("createWhatsAppSetupLink", () => {
  it("reuses an existing customer and returns the setup link url", async () => {
    const calls: { method: string; url: string; body?: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        calls.push({ method: init?.method ?? "GET", url, body: init?.body as string | undefined });
        if (url.endsWith("/platform/v1/customers?limit=100")) {
          return new Response(JSON.stringify({ data: [{ id: "kapso-cust-1", external_customer_id: "user-1" }] }));
        }
        if (url.endsWith("/setup_links")) {
          return new Response(JSON.stringify({ data: { id: "link-1", url: "https://setup.example.test/s/link" } }));
        }
        return new Response(JSON.stringify({ data: {} }), { status: 404 });
      })
    );
    const link = await createWhatsAppSetupLink("user-1");
    expect(link).toBe("https://setup.example.test/s/link");
    // no customer create call: the list found them
    expect(calls.filter((c) => c.method === "POST" && c.url.endsWith("/customers"))).toHaveLength(0);
    const linkCall = calls.find((c) => c.url.endsWith("/setup_links"));
    expect(JSON.parse(linkCall!.body!)).toMatchObject({
      setup_link: {
        allowed_connection_types: ["coexistence"],
        success_redirect_url: "https://made-up.example/?connected=whatsapp",
        failure_redirect_url: "https://made-up.example/?connect_failed=whatsapp",
      },
    });
    expect((linkCall as { headers?: never } | undefined) ?? true).toBeTruthy();
  });

  it("creates the customer when none matches, with the user id as external_customer_id", async () => {
    const posts: { url: string; body: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === "POST") posts.push({ url, body: init.body as string });
        if (url.endsWith("/platform/v1/customers?limit=100")) {
          return new Response(JSON.stringify({ data: [{ id: "kapso-cust-9", external_customer_id: "other" }] }));
        }
        if (url.endsWith("/customers")) {
          return new Response(JSON.stringify({ data: { id: "kapso-cust-2" } }));
        }
        if (url.endsWith("/setup_links")) {
          return new Response(JSON.stringify({ data: { url: "https://setup.example.test/s/new" } }));
        }
        return new Response(JSON.stringify({ data: {} }), { status: 404 });
      })
    );
    const link = await createWhatsAppSetupLink("user-7");
    expect(link).toBe("https://setup.example.test/s/new");
    expect(JSON.parse(posts[0].body)).toMatchObject({
      customer: { external_customer_id: "user-7" },
    });
  });
});

describe("handleKapsoEvent", () => {
  const receivedPayload = (overrides: Record<string, unknown> = {}) => ({
    phone_number_id: "pn-1",
    message: { id: "wamid-1", timestamp: "1766000000", text: { body: "can you do a video for RM500?" } },
    conversation: { id: "kapso-conv-1", phone_number: "60123456789", contact_name: "Glow Brand" },
    ...overrides,
  });

  const nowPayload = (overrides: Record<string, unknown> = {}) => ({
    ...receivedPayload(),
    message: { id: "wamid-now", timestamp: String(Math.floor(Date.now() / 1000)), text: { body: "hello" } },
    ...overrides,
  });

  const waConnection = { id: "conn-1", user_id: "user-1", provider: "whatsapp_business", external_account_id: "pn-1", token_encrypted: null, status: "active" };
  // a disconnected or errored connection: onMessageEvent must drop the event
  const waConnectionWith = (status: string) => ({ ...waConnection, status });

  it("creates the connection and a per-number message webhook when phone_number.created arrives", async () => {
    const { db, connections } = fakeDb({});
    const calls: { method: string; url: string; body?: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        calls.push({ method: init?.method ?? "GET", url, body: init?.body as string | undefined });
        if (url.includes("/platform/v1/customers?limit=100")) {
          return new Response(JSON.stringify({ data: [{ id: "kapso-cust-1", external_customer_id: "user-1" }] }));
        }
        if (url.includes("/webhooks") && (init?.method ?? "GET") === "GET") {
          return new Response(JSON.stringify({ data: [] })); // list: none yet
        }
        return new Response(JSON.stringify({ data: {} }), { status: 201 });
      })
    );
    await handleKapsoEvent(db as never, {
      event: "whatsapp.phone_number.created",
      payload: { phone_number_id: "pn-1", customer: { id: "kapso-cust-1" } },
    });
    expect(connections).toHaveLength(1);
    expect(connections[0]).toMatchObject({
      user_id: "user-1",
      provider: "whatsapp_business",
      external_account_id: "pn-1",
      provider_customer_id: "kapso-cust-1",
      status: "active",
    });
    const create = calls.find((c) => c.url.includes("/webhooks") && c.method === "POST");
    expect(create).toBeTruthy();
    expect(JSON.parse(create!.body!)).toMatchObject({
      whatsapp_webhook: {
        kind: "kapso",
        url: "https://made-up.example/api/webhooks/kapso",
        secret_key: "made-up-webhook-secret",
        events: ["whatsapp.message.received", "whatsapp.message.sent"],
        active: true,
        buffer_enabled: false,
      },
    });
  });

  it("a second phone_number.created skips the create when the list already has our url", async () => {
    const { db, connections } = fakeDb({ connections: [waConnection] });
    const calls: { method: string; url: string; body?: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        calls.push({ method: init?.method ?? "GET", url, body: init?.body as string | undefined });
        if (url.includes("/webhooks") && (init?.method ?? "GET") === "GET") {
          return new Response(
            JSON.stringify({ data: [{ id: "wh-1", url: "https://made-up.example/api/webhooks/kapso" }] })
          );
        }
        return new Response(JSON.stringify({ data: [] }), { status: 201 });
      })
    );
    await handleKapsoEvent(db as never, {
      event: "whatsapp.phone_number.created",
      payload: { phone_number_id: "pn-1", customer: { id: "kapso-cust-1" } },
    });
    expect(connections).toHaveLength(1); // unchanged
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  it("connectPhoneNumber twice: no duplicate connection, no second webhook create", async () => {
    // the connect route's repair path runs the same shared step twice in a row
    const { db, connections } = fakeDb({});
    const calls: { method: string; url: string; body?: string }[] = [];
    let webhookLists = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        calls.push({ method: init?.method ?? "GET", url, body: init?.body as string | undefined });
        if (url.includes("/platform/v1/customers?limit=100")) {
          return new Response(JSON.stringify({ data: [{ id: "kapso-cust-1", external_customer_id: "user-1" }] }));
        }
        if (url.includes("/webhooks") && (init?.method ?? "GET") === "GET") {
          webhookLists += 1;
          // the first list is empty (no webhook yet); after the create it exists
          return webhookLists === 1
            ? new Response(JSON.stringify({ data: [] }))
            : new Response(
                JSON.stringify({ data: [{ id: "wh-1", url: "https://made-up.example/api/webhooks/kapso" }] })
              );
        }
        return new Response(JSON.stringify({ data: {} }), { status: 201 });
      })
    );
    const { connectPhoneNumber } = await import("./kapso");
    await connectPhoneNumber(db as never, "pn-9", "kapso-cust-1");
    await connectPhoneNumber(db as never, "pn-9", "kapso-cust-1");
    // exactly one connection row, exactly one webhook create
    expect(connections).toHaveLength(1);
    expect(connections[0]).toMatchObject({
      user_id: "user-1",
      provider: "whatsapp_business",
      external_account_id: "pn-9",
      provider_customer_id: "kapso-cust-1",
    });
    expect(calls.filter((c) => c.url.includes("/webhooks") && c.method === "POST")).toHaveLength(1);
  });

  it("creates a pending conversation with no text stored", async () => {
    const { db, conversations, insertedMessages } = fakeDb({ connections: [waConnection] });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    await handleKapsoEvent(db as never, {
      event: "whatsapp.message.received",
      payload: nowPayload(),
    });
    expect(conversations).toHaveLength(1);
    expect(conversations[0]).toMatchObject({
      user_id: "user-1",
      connection_id: "conn-1",
      external_id: "60123456789", // the peer's phone number, stable
      peer_name: "Glow Brand",
      peer_handle: "60123456789",
      provider_conversation_id: "kapso-conv-1",
    });
    // the message text was dropped
    expect(insertedMessages).toHaveLength(0);
  });

  it("a message event for a revoked (disconnected) connection stores nothing", async () => {
    const { db, conversations, insertedMessages } = fakeDb({
      connections: [waConnectionWith("revoked")],
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    await handleKapsoEvent(db as never, {
      event: "whatsapp.message.received",
      payload: nowPayload(),
    });
    expect(conversations).toHaveLength(0);
    expect(insertedMessages).toHaveLength(0);
  });

  it("a message event for an errored connection stores nothing either", async () => {
    const { db, conversations } = fakeDb({
      connections: [waConnectionWith("error")],
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    await handleKapsoEvent(db as never, {
      event: "whatsapp.message.sent",
      payload: nowPayload(),
    });
    expect(conversations).toHaveLength(0);
  });

  it("ignores backfill older than 30 days for an unknown conversation", async () => {
    const { db, conversations, insertedMessages } = fakeDb({ connections: [waConnection] });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    await handleKapsoEvent(db as never, {
      event: "whatsapp.message.received",
      payload: receivedPayload(), // timestamp 1766000000 is far in the past
    });
    expect(conversations).toHaveLength(0);
    expect(insertedMessages).toHaveLength(0);
  });

  it("updates last_message_at on every event for a known conversation", async () => {
    const { db, conversations } = fakeDb({
      connections: [waConnection],
      conversations: [
        {
          id: "conv-1",
          user_id: "user-1",
          connection_id: "conn-1",
          external_id: "60123456789",
          consent: "no",
          deal_id: null,
          peer_name: "Glow Brand",
          provider_conversation_id: "kapso-conv-1",
          last_message_at: new Date(0).toISOString(),
        },
      ],
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    await handleKapsoEvent(db as never, {
      event: "whatsapp.message.received",
      payload: nowPayload({ message: { id: "wamid-n", timestamp: String(Math.floor(Date.now() / 1000)), text: { body: "yo" } } }),
    });
    expect(new Date(conversations[0].last_message_at as string).getTime()).toBeGreaterThan(new Date(0).getTime());
  });

  it("appends a live message to a consented conversation, received = client", async () => {
    const { db, conversations, insertedMessages } = fakeDb({
      connections: [waConnection],
      conversations: [
        {
          id: "conv-1",
          user_id: "user-1",
          connection_id: "conn-1",
          external_id: "60123456789",
          consent: "yes",
          deal_id: "deal-1",
          peer_name: "Glow Brand",
          peer_handle: "60123456789",
          provider_conversation_id: "kapso-conv-1",
        },
      ],
    });
    await handleKapsoEvent(db as never, {
      event: "whatsapp.message.received",
      payload: receivedPayload(),
    });
    expect(insertedMessages).toHaveLength(1);
    expect(insertedMessages[0]).toMatchObject({
      deal_id: "deal-1",
      sender: "client",
      external_id: "wamid-1",
      body: "can you do a video for RM500?",
    });
    expect(conversations[0].provider_conversation_id).toBe("kapso-conv-1");
  });

  it("her own reply from the phone (sent, origin business_app) = creator", async () => {
    const { db, insertedMessages } = fakeDb({
      connections: [waConnection],
      conversations: [
        {
          id: "conv-1",
          user_id: "user-1",
          connection_id: "conn-1",
          external_id: "60123456789",
          consent: "yes",
          deal_id: "deal-1",
          peer_name: "Glow Brand",
          peer_handle: "60123456789",
          provider_conversation_id: "kapso-conv-1",
        },
      ],
    });
    await handleKapsoEvent(db as never, {
      event: "whatsapp.message.sent",
      payload: receivedPayload({
        message: {
          id: "wamid-2",
          timestamp: "1766000100",
          text: { body: "ok can!" },
          kapso: { origin: "business_app", direction: "outbound" },
        },
      }),
    });
    expect(insertedMessages[0]).toMatchObject({ sender: "creator", external_id: "wamid-2", body: "ok can!" });
  });

  it("drops a message for a conversation she said no to", async () => {
    const { db, insertedMessages } = fakeDb({
      connections: [waConnection],
      conversations: [
        {
          id: "conv-1",
          user_id: "user-1",
          connection_id: "conn-1",
          external_id: "60123456789",
          consent: "no",
          deal_id: null,
          peer_name: "Glow Brand",
          provider_conversation_id: "kapso-conv-1",
        },
      ],
    });
    await handleKapsoEvent(db as never, {
      event: "whatsapp.message.received",
      payload: receivedPayload(),
    });
    expect(insertedMessages).toHaveLength(0);
  });

  it("ignores events for an unknown phone number", async () => {
    const { db, conversations, insertedMessages } = fakeDb({ connections: [waConnection] });
    await handleKapsoEvent(db as never, {
      event: "whatsapp.message.received",
      payload: receivedPayload({ phone_number_id: "pn-unknown" }),
    });
    expect(conversations).toHaveLength(0);
    expect(insertedMessages).toHaveLength(0);
  });
});

describe("loadWhatsAppHistory", () => {
  it("pages through the conversation, asks fields=kapso(direction,content), maps direction", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        const url = new URL(String(input));
        calls.push(url.pathname + url.search);
        if (url.searchParams.get("after") === null) {
          return new Response(
            JSON.stringify({
              data: [
                { id: "wamid-1", timestamp: "1766000000", text: { body: "hi" }, kapso: { direction: "inbound", content: "hi" } },
                { id: "wamid-2", timestamp: "1766000060", text: { body: "ok" }, kapso: { direction: "outbound", content: "ok" } },
              ],
              paging: { cursors: { after: "cursor-1" } },
            })
          );
        }
        return new Response(
          JSON.stringify({
            data: [
              // no text.body: the kapso.content fallback
              { id: "wamid-3", timestamp: "1766000120", kapso: { direction: "inbound", content: "thanks" } },
            ],
            paging: {},
          })
        );
      })
    );
    const messages = await loadWhatsAppHistory({ phoneNumberId: "pn-1", providerConversationId: "kapso-conv-1" });
    expect(messages).toHaveLength(3);
    expect(messages.map((m) => m.sender)).toEqual(["client", "creator", "client"]);
    expect(messages[2].body).toBe("thanks");
    expect(new Date(1766000000 * 1000).toISOString()).toBe(messages[0].sentAt.toISOString());
    // both pages asked for the fields param and stopped after page 2 (no cursor)
    expect(calls).toHaveLength(2);
    for (const c of calls) expect(c).toContain("fields=kapso%28direction%2Ccontent%29");
    expect(calls[0]).toContain("conversation_id=kapso-conv-1");
    expect(calls[1]).toContain("after=cursor-1");
  });

  it("stops at 300 messages (3 pages of 100)", async () => {
    let pages = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        pages += 1;
        const data = Array.from({ length: 100 }, (_, i) => ({
          id: `wamid-${pages}-${i}`,
          timestamp: String(1766000000 + pages * 100 + i),
          text: { body: `m ${pages}-${i}` },
          kapso: { direction: "inbound", content: `m ${pages}-${i}` },
        }));
        return new Response(JSON.stringify({ data, paging: { cursors: { after: "cursor" } } }));
      })
    );
    const messages = await loadWhatsAppHistory({ phoneNumberId: "pn-1", providerConversationId: "kapso-conv-1" });
    expect(messages).toHaveLength(300);
    expect(pages).toBe(3);
  });
});
