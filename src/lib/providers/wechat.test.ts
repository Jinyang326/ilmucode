import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createCipheriv } from "node:crypto";
import { seal } from "../secretBox";
import { checkQrStatus, syncWeChat, ILINK_API_URL } from "./wechat";

/**
 * WeChat ClawBot unit tests over a mocked fetch (a fake iLink server) and a
 * fake db. All ids, tokens, keys and texts are made up.
 */

const SECRET = Buffer.from(new Uint8Array(32).fill(11)).toString("base64");

// a made-up 16-byte AES key and plaintext image bytes
const AES_KEY = Buffer.from(new Uint8Array(16).fill(0xab));
const PLAINTEXT = Buffer.from("fake-jpg-bytes-not-a-real-image", "utf8");

function encryptAesEcb(plaintext: Buffer, key: Buffer): Buffer {
  const cipher = createCipheriv("aes-128-ecb", key, null);
  return Buffer.concat([cipher.update(plaintext), cipher.final()]);
}

/** A fake db that records inbox_items inserts and connection updates. */
function fakeDb() {
  const insertedItems: Record<string, unknown>[] = [];
  const connectionsUpserts: Record<string, unknown>[] = [];
  const connectionUpdates: { patch: Record<string, unknown> }[] = [];
  const db = {
    from: (table: string) => {
      const filters: [string, unknown][] = [];
      let pending: { data: unknown } | null = null;
      const obj: Record<string, unknown> = {
        select: vi.fn(() => obj),
        eq: vi.fn((col: string, val: unknown) => (filters.push([col, val]), obj)),
        is: vi.fn((col: string, val: unknown) => (filters.push([col, val]), obj)),
        not: vi.fn(() => obj),
        order: vi.fn(() => obj),
        limit: vi.fn(() => obj),
        maybeSingle: vi.fn(() => obj),
        single: vi.fn(() => obj),
        insert: vi.fn((rows: Record<string, unknown> | Record<string, unknown>[]) => {
          const list = Array.isArray(rows) ? rows : [rows];
          if (table === "inbox_items") insertedItems.push(...list);
          pending = { data: list };
          return obj;
        }),
        upsert: vi.fn((row: Record<string, unknown>) => {
          if (table === "connections") connectionsUpserts.push(row);
          pending = { data: [row] };
          return obj;
        }),
        update: vi.fn((patch: Record<string, unknown>) => {
          if (table === "connections") connectionUpdates.push({ patch });
          pending = null;
          return obj;
        }),
        then: (onOk: (v: unknown) => void) =>
          Promise.resolve({ data: pending ? pending.data : null, error: null }).then(onOk),
      };
      return obj;
    },
  };
  return { db, insertedItems, connectionsUpserts, connectionUpdates };
}

beforeEach(() => {
  process.env.CONNECTION_SECRET = SECRET;
  vi.stubEnv("ILMU_API_KEY", "made-up");
});

afterEach(() => {
  delete process.env.CONNECTION_SECRET;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const connection = (overrides: Record<string, unknown> = {}) => ({
  id: "conn-1",
  user_id: "user-1",
  provider: "wechat",
  display_name: "WeChat ClawBot",
  external_account_id: "ilink-bot-9",
  token_encrypted: seal(JSON.stringify({ token: "made-up-bot-token", baseurl: "https://ilink.example.test" })),
  sync_cursor: null,
  last_synced_at: null,
  ...overrides,
});

/** A fetch mock standing in for the iLink server and the CDN. */
function ilinkFetch(routes: { urlIncludes: string; method?: string; body: () => unknown }[]) {
  const calls: { method: string; url: string; body?: string; headers: Record<string, string> }[] = [];
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    calls.push({ method, url: url.pathname, body: init?.body as string | undefined, headers: (init?.headers ?? {}) as Record<string, string> });
    for (const r of routes) {
      if (url.pathname.includes(r.urlIncludes) && (r.method ?? "GET") === method) {
        return new Response(JSON.stringify(r.body()));
      }
    }
    return new Response(JSON.stringify({}), { status: 404 });
  });
  return { calls, mock };
}

describe("checkQrStatus", () => {
  it("stores the connection sealed on confirmed, with the bot id and baseurl", async () => {
    const { db, connectionsUpserts } = fakeDb();
    vi.stubGlobal(
      "fetch",
      ilinkFetch([
        {
          urlIncludes: "get_qrcode_status",
          body: () => ({
            status: "confirmed",
            bot_token: "made-up-bot-token",
            ilink_bot_id: "ilink-bot-1",
            baseurl: "https://ilink.one.example.test",
          }),
        },
      ]).mock
    );
    const r = await checkQrStatus(db as never, "user-1", "qr-made-up");
    expect(r).toEqual({ status: "confirmed", connectionStored: true });
    expect(connectionsUpserts).toHaveLength(1);
    expect(connectionsUpserts[0]).toMatchObject({
      user_id: "user-1",
      provider: "wechat",
      external_account_id: "ilink-bot-1",
      status: "active",
      sync_cursor: null,
    });
    // the token is sealed, not plaintext
    const stored = connectionsUpserts[0].token_encrypted as string;
    expect(stored.startsWith("v1.")).toBe(true);
    expect(stored).not.toContain("made-up-bot-token");
  });

  it("reports wait/scaned without storing anything", async () => {
    const { db, connectionsUpserts } = fakeDb();
    vi.stubGlobal(
      "fetch",
      ilinkFetch([{ urlIncludes: "get_qrcode_status", body: () => ({ status: "scaned" }) }]).mock
    );
    const r = await checkQrStatus(db as never, "user-1", "qr-made-up");
    expect(r).toEqual({ status: "scaned" });
    expect(connectionsUpserts).toHaveLength(0);
  });
});

describe("syncWeChat", () => {
  it("turns text items into masked inbox items and advances the cursor", async () => {
    const { db, insertedItems, connectionUpdates } = fakeDb();
    vi.stubGlobal(
      "fetch",
      ilinkFetch([
        {
          urlIncludes: "getupdates",
          method: "POST",
          body: () => ({
            ret: 0,
            msgs: [
              {
                message_id: "wx-mid-1",
                create_time_ms: 1766000000000,
                item_list: [{ type: 1, msg_id: "i-1", text_item: { text: "my IC is 900101-05-1234, call 012-345 6789" } }],
              },
            ],
            get_updates_buf: "new-buf-made-up",
          }),
        },
      ]).mock
    );
    const r = await syncWeChat(db as never, connection());
    expect(r).toEqual({ newItems: 1 });
    expect(insertedItems).toHaveLength(1);
    expect(insertedItems[0]).toMatchObject({ connection_id: "conn-1", kind: "text" });
    expect(insertedItems[0].masked_text).toBe("my IC is [IC], call [PHONE]");
    expect(connectionUpdates.at(-1)?.patch).toMatchObject({ sync_cursor: "new-buf-made-up" });
  });

  it("downloads, decrypts and OCRs image items into masked inbox items", async () => {
    const { db, insertedItems } = fakeDb();
    const cdnUrl = "https://cdn.example.test/img-made-up";
    // the OCR path (ILMU) returns a transcript; the CDN returns ciphertext
    const ilink = ilinkFetch([
      {
        urlIncludes: "getupdates",
        method: "POST",
        body: () => ({
          ret: 0,
          msgs: [
            {
              message_id: "wx-mid-2",
              item_list: [
                {
                  type: 2,
                  msg_id: "i-2",
                  image_item: { media: { full_url: cdnUrl, aes_key: AES_KEY.toString("base64") } },
                },
              ],
            },
          ],
          get_updates_buf: "buf-2",
        }),
      },
    ]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.host === "cdn.example.test") {
        return new Response(new Uint8Array(encryptAesEcb(PLAINTEXT, AES_KEY)));
      }
      // ILMU call: the screenshot OCR transcript
      if (url.pathname.endsWith("/chat/completions")) {
        return new Response(
          JSON.stringify({ choices: [{ message: { content: "Client: RM500 for 1 video" } }] })
        );
      }
      return ilink.mock(input, init);
    });
    vi.stubGlobal("fetch", fetchMock);

    const r = await syncWeChat(db as never, connection());
    expect(r).toEqual({ newItems: 1 });
    expect(insertedItems[0]).toMatchObject({ kind: "image", masked_text: "Client: RM500 for 1 video" });
    // the OCR call carried the decrypted image as a data URL
    const ocrBody = JSON.parse(
      (fetchMock.mock.calls.find((c) => new URL(String(c[0])).pathname.endsWith("/chat/completions"))![1] as RequestInit).body as string
    );
    expect(ocrBody.messages[1].content[1].image_url.url).toBe(
      `data:image/jpeg;base64,${PLAINTEXT.toString("base64")}`
    );
  });

  it("a .txt file item becomes text; another extension is skipped", async () => {
    const { db, insertedItems } = fakeDb();
    const txtUrl = "https://cdn.example.test/notes.txt";
    const otherUrl = "https://cdn.example.test/contract.pdf";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        if (url.host === "cdn.example.test" && url.pathname.endsWith(".txt")) {
          return new Response(new Uint8Array(encryptAesEcb(Buffer.from("price RM500", "utf8"), AES_KEY)));
        }
        if (url.host === "cdn.example.test") {
          return new Response(new Uint8Array(encryptAesEcb(PLAINTEXT, AES_KEY)));
        }
        if (url.pathname.endsWith("/chat/completions")) {
          return new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }] }));
        }
        if (url.pathname.includes("getupdates")) {
          return new Response(
            JSON.stringify({
              ret: 0,
              msgs: [
                {
                  message_id: "wx-mid-3",
                  item_list: [
                    {
                      type: 4,
                      msg_id: "i-3",
                      file_item: { media: { full_url: txtUrl, aes_key: AES_KEY.toString("base64") }, file_name: "notes.txt" },
                    },
                    {
                      type: 4,
                      msg_id: "i-4",
                      file_item: { media: { full_url: otherUrl, aes_key: AES_KEY.toString("base64") }, file_name: "contract.pdf" },
                    },
                  ],
                },
              ],
              get_updates_buf: "buf-3",
            })
          );
        }
        return new Response(JSON.stringify({}), { status: 404 });
      })
    );
    const r = await syncWeChat(db as never, connection());
    expect(r).toEqual({ newItems: 1 });
    expect(insertedItems[0]).toMatchObject({ kind: "file", masked_text: "price RM500" });
  });

  it("sends the ilink headers with the bot token and the stored cursor", async () => {
    const { db } = fakeDb();
    const calls: { method: string; url: string; body?: string; headers: Record<string, string> }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        calls.push({
          method: init?.method ?? "GET",
          url: url.pathname,
          body: init?.body as string | undefined,
          headers: (init?.headers ?? {}) as Record<string, string>,
        });
        return new Response(JSON.stringify({ ret: 0, msgs: [], get_updates_buf: "buf-next" }));
      })
    );
    await syncWeChat(db as never, connection({ sync_cursor: "cursor-made-up" }));
    const call = calls[0];
    expect(call.url).toContain("getupdates");
    expect(call.headers.AuthorizationType).toBe("ilink_bot_token");
    expect(call.headers.Authorization).toContain("Bearer ");
    expect(call.headers["X-WECHAT-UIN"]).toBeTruthy();
    expect(JSON.parse(call.body!)).toMatchObject({ get_updates_buf: "cursor-made-up" });
    expect(ILINK_API_URL).toBe("https://ilinkai.weixin.qq.com");
  });

  it("stores nothing and throws on an unknown token (session error)", async () => {
    const { db, insertedItems } = fakeDb();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ errcode: -14, errmsg: "session timeout" })))
    );
    const err = await syncWeChat(db as never, connection()).catch((e) => e);
    expect((err as Error).message).toContain("getupdates");
    expect(insertedItems).toHaveLength(0);
  });
});
