import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createCipheriv } from "node:crypto";
import { open as openSecret, seal } from "../secretBox";
import { checkQrStatus, isAllowedIlinkHost, syncWeChat, ILINK_API_URL } from "./wechat";

/**
 * WeChat ClawBot unit tests over a mocked fetch (a fake iLink server) and a
 * fake db that enforces the inbox_items NOT NULL user_id from 0003. All ids,
 * tokens, keys and texts are made up.
 */

const SECRET = Buffer.from(new Uint8Array(32).fill(11)).toString("base64");
const MAX_FILE_BYTES = 10 * 1024 * 1024;

// a made-up 16-byte AES key and plaintext image bytes
const AES_KEY = Buffer.from(new Uint8Array(16).fill(0xab));
const PLAINTEXT = Buffer.from("fake-png-bytes-not-a-real-image", "utf8");

function encryptAesEcb(plaintext: Buffer, key: Buffer): Buffer {
  const cipher = createCipheriv("aes-128-ecb", key, null);
  return Buffer.concat([cipher.update(plaintext), cipher.final()]);
}

/** A fake db that enforces inbox_items.user_id NOT NULL (as 0003 does) and,
 * when external_id is present, the unique key of migration 0010 on
 * (connection_id, external_id) — a duplicate insert answers 23505. */
function fakeDb() {
  const insertedItems: Record<string, unknown>[] = [];
  const connectionsUpserts: Record<string, unknown>[] = [];
  const connectionUpdates: { patch: Record<string, unknown>; filters: [string, unknown][] }[] = [];
  // rows another user owns, for the ownership guard (select + maybeSingle)
  const ownedRows: { external_account_id: string; user_id: string }[] = [];
  const db = {
    from: (table: string) => {
      const filters: [string, unknown][] = [];
      let pending: { data: unknown } | null = null;
      const obj: Record<string, unknown> = {
        select: vi.fn(() => obj),
        eq: vi.fn((col: string, val: unknown) => (filters.push([col, val]), obj)),
        neq: vi.fn((col: string, val: unknown) => (filters.push([`${col}!=`, val]), obj)),
        is: vi.fn((col: string, val: unknown) => (filters.push([col, val]), obj)),
        not: vi.fn(() => obj),
        order: vi.fn(() => obj),
        limit: vi.fn(() => obj),
        maybeSingle: vi.fn(() => obj),
        single: vi.fn(() => obj),
        insert: vi.fn((rows: Record<string, unknown> | Record<string, unknown>[]) => {
          const list = Array.isArray(rows) ? rows : [rows];
          if (table === "inbox_items") {
            for (const row of list) {
              if (!row.user_id) {
                return {
                  then: (onOk: (v: unknown) => void) =>
                    Promise.resolve({
                      data: null,
                      error: { message: "null value in column user_id", code: "23502" },
                    }).then(onOk),
                };
              }
              if (
                row.external_id &&
                insertedItems.some((r) => r.connection_id === row.connection_id && r.external_id === row.external_id)
              ) {
                return {
                  then: (onOk: (v: unknown) => void) =>
                    Promise.resolve({
                      data: null,
                      error: { message: "duplicate key inbox_items_connection_external", code: "23505" },
                    }).then(onOk),
                };
              }
            }
            insertedItems.push(...list);
          }
          pending = { data: list };
          return obj;
        }),
        upsert: vi.fn((rows: Record<string, unknown> | Record<string, unknown>[]) => {
          if (table === "connections") {
            connectionsUpserts.push(...(Array.isArray(rows) ? rows : [rows]));
            pending = { data: rows };
            return obj;
          }
          if (table === "inbox_items") {
            // ignoreDuplicates: skip rows the unique key already covers
            const list = Array.isArray(rows) ? rows : [rows];
            for (const row of list) {
              if (!row.user_id) {
                return {
                  then: (onOk: (v: unknown) => void) =>
                    Promise.resolve({
                      data: null,
                      error: { message: "null value in column user_id", code: "23502" },
                    }).then(onOk),
                };
              }
            }
            const fresh = list.filter(
              (row) =>
                !row.external_id ||
                !insertedItems.some((r) => r.connection_id === row.connection_id && r.external_id === row.external_id)
            );
            insertedItems.push(...fresh);
            pending = { data: fresh };
            return obj;
          }
          pending = { data: rows };
          return obj;
        }),
        update: vi.fn((patch: Record<string, unknown>) => {
          // filters is the live array of this from() call: eq/neq land on it
          // after update() (the chain is update().eq().neq()), so the
          // reference, not a copy, is recorded
          if (table === "connections") connectionUpdates.push({ patch, filters });
          pending = null;
          return obj;
        }),
        then: (onOk: (v: unknown) => void) => {
          // the ownership lookup (connectionOwner's select on provider +
          // external_account_id): the row when another user owns it
          if (pending == null && table === "connections" && filters.length === 2 && filters[0][0] === "provider") {
            const [, extId] = filters[1];
            const owned = ownedRows.find((r) => r.external_account_id === extId) ?? null;
            return Promise.resolve({ data: owned, error: null }).then(onOk);
          }
          return Promise.resolve({ data: pending ? pending.data : null, error: null }).then(onOk);
        },
      };
      return obj;
    },
  };
  return { db, insertedItems, connectionsUpserts, connectionUpdates, ownedRows };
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

/** Record what a fetch mock saw (URL, method, body, headers). */
type Seen = { method: string; url: URL; body?: string; headers: Record<string, string> };

function seeingFetch(handle: (seen: Seen) => Response) {
  const calls: Seen[] = [];
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const seen: Seen = {
      method: init?.method ?? "GET",
      url,
      body: init?.body as string | undefined,
      headers: (init?.headers ?? {}) as Record<string, string>,
    };
    calls.push(seen);
    return handle(seen);
  });
  return { calls, mock };
}

const getupdatesBody = (msgs: unknown[], cursor = "buf-next") =>
  new Response(JSON.stringify({ ret: 0, msgs, get_updates_buf: cursor }));

/** Find a fetch call by endpoint (notifystart runs before getupdates now). */
const callTo = (calls: Seen[], endpoint: string) => calls.find((c) => c.url.pathname.includes(endpoint))!;

// fresh per call: a Response body is single-use and the OCR path can retry
const ocrResponse = () =>
  new Response(JSON.stringify({ choices: [{ message: { content: "Client: RM500 for 1 video" } }] }));

describe("isAllowedIlinkHost", () => {
  it("accepts Tencent https hosts and rejects everything else", () => {
    expect(isAllowedIlinkHost("https://ilinkai.weixin.qq.com")).toBe(true);
    expect(isAllowedIlinkHost("https://szextshort.weixin.qq.com")).toBe(true);
    expect(isAllowedIlinkHost("https://foo.qq.com")).toBe(true);
    expect(isAllowedIlinkHost("http://ilinkai.weixin.qq.com")).toBe(false); // not https
    expect(isAllowedIlinkHost("https://evil.example.test")).toBe(false);
    expect(isAllowedIlinkHost("https://weixin.qq.com.evil.example.test")).toBe(false); // not a subdomain
    expect(isAllowedIlinkHost("not a url")).toBe(false);
  });

  it("accepts Tencent's overseas wechat.com hosts (the international IDC)", () => {
    expect(isAllowedIlinkHost("https://ilinkai.wechat.com")).toBe(true);
    expect(isAllowedIlinkHost("https://ilinkai.weixin.qq.com")).toBe(true);
    expect(isAllowedIlinkHost("https://wechat.com")).toBe(true);
    // look-alikes stay rejected
    expect(isAllowedIlinkHost("https://wechat.com.evil.example.test")).toBe(false);
    expect(isAllowedIlinkHost("https://evilwechat.com")).toBe(false);
    expect(isAllowedIlinkHost("http://ilinkai.wechat.com")).toBe(false); // not https
  });
});

describe("checkQrStatus", () => {
  it("stores the connection sealed on confirmed, with the bot id and baseurl", async () => {
    const { db, connectionsUpserts } = fakeDb();
    vi.stubGlobal(
      "fetch",
      seeingFetch(() =>
        new Response(
          JSON.stringify({
            status: "confirmed",
            bot_token: "made-up-bot-token",
            ilink_bot_id: "ilink-bot-1",
            baseurl: "https://szextshort.weixin.qq.com",
          })
        )
      ).mock
    );
    const r = await checkQrStatus(db as never, "user-1", "qr-made-up");
    expect(r).toEqual({ status: "confirmed", connectionStored: true });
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

  it("revokes the user's older WeChat connections on a confirmed login (5 Dec: a re-scan after session expired)", async () => {
    const { db, connectionUpdates } = fakeDb();
    vi.stubGlobal(
      "fetch",
      seeingFetch(() =>
        new Response(
          JSON.stringify({
            status: "confirmed",
            bot_token: "made-up-bot-token-b",
            ilink_bot_id: "ilink-bot-b",
            baseurl: "https://szextshort.weixin.qq.com",
          })
        )
      ).mock
    );
    await checkQrStatus(db as never, "user-1", "qr-made-up");
    const revoke = connectionUpdates.find((u) => u.patch.status === "revoked");
    expect(revoke).toMatchObject({
      patch: { status: "revoked" },
      // scoped to her WeChat rows that are not the fresh bot
      filters: [
        ["user_id", "user-1"],
        ["provider", "wechat"],
        ["external_account_id!=", "ilink-bot-b"],
      ],
    });
  });

  it("keepOthers (Add another account): the fresh bot is stored and her other WeChat rows stay", async () => {
    const { db, connectionUpdates, connectionsUpserts } = fakeDb();
    vi.stubGlobal(
      "fetch",
      seeingFetch(() =>
        new Response(
          JSON.stringify({ status: "confirmed", bot_token: "made-up-bot-token-c", ilink_bot_id: "ilink-bot-c" })
        )
      ).mock
    );
    const r = await checkQrStatus(db as never, "user-1", "qr-made-up", { keepOthers: true });
    expect(r).toMatchObject({ status: "confirmed", connectionStored: true });
    expect(connectionsUpserts.at(-1)).toMatchObject({ external_account_id: "ilink-bot-c", status: "active" });
    expect(connectionUpdates.find((u) => u.patch.status === "revoked")).toBeUndefined();
  });

  it("throws when the revoke update fails, so a half-reconnected state is never silent", async () => {
    const { db } = fakeDb();
    const { from } = db;
    let n = 0;
    db.from = ((table: string) => {
      const chain = from(table) as Record<string, unknown>;
      if (table === "connections") {
        n += 1;
        if (n === 3) {
          // the revoke call (the ownership select was first, the upsert second)
          return {
            ...chain,
            update: vi.fn(() => ({
              eq: vi.fn(() => ({
                eq: vi.fn(() => ({
                  neq: vi.fn(() => ({
                    then: (onOk: (v: unknown) => void) =>
                      Promise.resolve({ data: null, error: { message: "made-up revoke failure" } }).then(onOk),
                  })),
                })),
              })),
            })),
          };
        }
      }
      return chain;
    }) as typeof from;
    vi.stubGlobal(
      "fetch",
      seeingFetch(() =>
        new Response(
          JSON.stringify({ status: "confirmed", bot_token: "made-up-bot-token", ilink_bot_id: "ilink-bot-1" })
        )
      ).mock
    );
    await expect(checkQrStatus(db as never, "user-1", "qr-made-up")).rejects.toThrow("made-up revoke failure");
  });

  it("posts notifystart to the bot's own baseurl with the bot token after the upsert", async () => {
    const { db, connectionsUpserts } = fakeDb();
    const { calls, mock } = seeingFetch(() =>
      new Response(
        JSON.stringify({
          status: "confirmed",
          bot_token: "made-up-bot-token",
          ilink_bot_id: "ilink-bot-1",
          baseurl: "https://szextshort.weixin.qq.com",
        })
      )
    );
    vi.stubGlobal("fetch", mock);
    const r = await checkQrStatus(db as never, "user-1", "qr-made-up");
    expect(r).toEqual({ status: "confirmed", connectionStored: true });
    const notify = callTo(calls, "notifystart");
    // after the upsert: it is the only other call besides the status poll
    expect(calls.map((c) => c.url.pathname)).toEqual([
      expect.stringContaining("get_qrcode_status"),
      expect.stringContaining("notifystart"),
    ]);
    expect(notify.method).toBe("POST");
    expect(notify.url.host).toBe("szextshort.weixin.qq.com");
    expect(notify.headers.Authorization).toBe("Bearer made-up-bot-token");
    expect(JSON.parse(notify.body!)).toEqual({
      base_info: { channel_version: "2.4.10", bot_agent: "BriefCheck" },
    });
    expect(connectionsUpserts).toHaveLength(1);
  });

  it("still confirms when notifystart fails (HTTP 500 or ret != 0)", async () => {
    for (const reply of [new Response("oops", { status: 500 }), new Response(JSON.stringify({ ret: -1 }))]) {
      const { db } = fakeDb();
      vi.stubGlobal(
        "fetch",
        seeingFetch((seen) =>
          seen.url.pathname.includes("notifystart")
            ? reply
            : new Response(
                JSON.stringify({
                  status: "confirmed",
                  bot_token: "made-up-bot-token",
                  ilink_bot_id: "ilink-bot-1",
                  baseurl: "https://szextshort.weixin.qq.com",
                })
              )
        ).mock
      );
      const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const r = await checkQrStatus(db as never, "user-1", "qr-made-up");
        expect(r).toEqual({ status: "confirmed", connectionStored: true });
        expect(errSpy).toHaveBeenCalled();
      } finally {
        errSpy.mockRestore();
      }
    }
  });

  it("a bot id owned by another user: nothing stored, nothing revoked, a telling status", async () => {
    // defence in depth: bot ids are new per scan, but a stored one must stay
    // with its owner — even a revoked row of another user is never re-owned
    const { db, connectionsUpserts, connectionUpdates, ownedRows } = fakeDb();
    ownedRows.push({ external_account_id: "ilink-bot-taken", user_id: "user-2" });
    vi.stubGlobal(
      "fetch",
      seeingFetch(() =>
        new Response(
          JSON.stringify({
            status: "confirmed",
            bot_token: "made-up-bot-token",
            ilink_bot_id: "ilink-bot-taken",
            baseurl: "https://szextshort.weixin.qq.com",
          })
        )
      ).mock
    );
    const r = await checkQrStatus(db as never, "user-1", "qr-made-up");
    expect(r).toEqual({ status: "owned_by_another_user" });
    expect(connectionsUpserts).toHaveLength(0);
    expect(connectionUpdates).toHaveLength(0);
  });

  it("reports scaned_but_redirect with the redirect host", async () => {
    const { db } = fakeDb();
    vi.stubGlobal(
      "fetch",
      seeingFetch(() =>
        new Response(JSON.stringify({ status: "scaned_but_redirect", redirect_host: "szlong.weixin.qq.com" }))
      ).mock
    );
    const r = await checkQrStatus(db as never, "user-1", "qr-made-up");
    expect(r).toEqual({ status: "scaned_but_redirect", redirectHost: "https://szlong.weixin.qq.com" });
  });

  it("an international account: redirect to the overseas IDC, confirm there, sync on it", async () => {
    // the exact live sequence: scaned_but_redirect with Tencent's overseas
    // host, then a confirmed poll against that host
    const { db, connectionsUpserts } = fakeDb();
    const replies = [
      new Response(JSON.stringify({ status: "scaned_but_redirect", redirect_host: "ilinkai.wechat.com" })),
      new Response(
        JSON.stringify({
          status: "confirmed",
          bot_token: "made-up-bot-token",
          ilink_bot_id: "ilink-bot-idc",
          baseurl: "https://ilinkai.wechat.com",
        })
      ),
    ];
    const { calls, mock } = seeingFetch((seen) =>
      seen.url.pathname.includes("notifystart")
        ? new Response(JSON.stringify({ ret: 0 }))
        : replies.shift()!
    );
    vi.stubGlobal("fetch", mock);

    const first = await checkQrStatus(db as never, "user-1", "qr-made-up");
    expect(first).toEqual({ status: "scaned_but_redirect", redirectHost: "https://ilinkai.wechat.com" });

    const second = await checkQrStatus(db as never, "user-1", "qr-made-up", {
      host: first.redirectHost,
    });
    expect(second).toEqual({ status: "confirmed", connectionStored: true });
    // the confirmed poll and the notifystart after it both went to the IDC host
    expect(calls[1].url.host).toBe("ilinkai.wechat.com");
    expect(callTo(calls, "notifystart").url.host).toBe("ilinkai.wechat.com");

    // the stored baseurl is the IDC, so later syncs poll it too
    const stored = connectionsUpserts[0].token_encrypted as string;
    expect(JSON.parse(openSecret(stored))).toMatchObject({
      baseurl: "https://ilinkai.wechat.com",
    });
    const conn = { ...connection(), token_encrypted: stored };
    const sync = seeingFetch(() => getupdatesBody([]));
    vi.stubGlobal("fetch", sync.mock);
    await syncWeChat(db as never, conn);
    expect(callTo(sync.calls, "getupdates").url.host).toBe("ilinkai.wechat.com");
  });

  it("polls the given host and sends the verify code when asked", async () => {
    const { db } = fakeDb();
    const { calls, mock } = seeingFetch(() => new Response(JSON.stringify({ status: "wait" })));
    vi.stubGlobal("fetch", mock);
    await checkQrStatus(db as never, "user-1", "qr-made-up", {
      host: "https://szlong.weixin.qq.com",
      verifyCode: "123456",
    });
    expect(calls[0].url.host).toBe("szlong.weixin.qq.com");
    expect(calls[0].url.searchParams.get("verify_code")).toBe("123456");
  });

  it("passes the blocked, expired and binded_redirect statuses through", async () => {
    const { db } = fakeDb();
    for (const status of ["verify_code_blocked", "expired", "binded_redirect"] as const) {
      vi.stubGlobal("fetch", seeingFetch(() => new Response(JSON.stringify({ status }))).mock);
      const r = await checkQrStatus(db as never, "user-1", "qr-made-up");
      expect(r).toEqual({ status });
    }
  });
});

describe("syncWeChat", () => {
  it("calls notifystart before getupdates, on the bot's own base with the token", async () => {
    const { db } = fakeDb();
    const { calls, mock } = seeingFetch(() => getupdatesBody([]));
    vi.stubGlobal("fetch", mock);
    const conn = connection();
    conn.token_encrypted = seal(
      JSON.stringify({ token: "made-up-bot-token", baseurl: "https://szextshort.weixin.qq.com" })
    );
    await syncWeChat(db as never, conn);
    const notify = callTo(calls, "notifystart");
    expect(calls.map((c) => c.url.pathname)).toEqual([
      expect.stringContaining("notifystart"),
      expect.stringContaining("getupdates"),
    ]);
    expect(notify.method).toBe("POST");
    expect(notify.url.host).toBe("szextshort.weixin.qq.com");
    expect(notify.headers.Authorization).toBe("Bearer made-up-bot-token");
    expect(JSON.parse(notify.body!)).toEqual({
      base_info: { channel_version: "2.4.10", bot_agent: "BriefCheck" },
    });
  });

  it("a notifystart failure does not stop the sync (items still stored)", async () => {
    const { db, insertedItems, connectionUpdates } = fakeDb();
    vi.stubGlobal(
      "fetch",
      seeingFetch((seen) =>
        seen.url.pathname.includes("notifystart")
          ? new Response("oops", { status: 500 })
          : getupdatesBody([
              {
                message_id: "wx-mid-ns",
                item_list: [{ type: 1, msg_id: "i-ns", text_item: { text: "still syncs" } }],
              },
            ])
      ).mock
    );
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const r = await syncWeChat(db as never, connection());
      expect(r).toEqual({ newItems: 1 });
      expect(insertedItems[0].masked_text).toBe("still syncs");
      expect(connectionUpdates.at(-1)?.patch).toMatchObject({ sync_cursor: "buf-next" });
    } finally {
      errSpy.mockRestore();
    }
  });

  it("turns text items into masked inbox items with the connection's user id", async () => {
    const { db, insertedItems, connectionUpdates } = fakeDb();
    vi.stubGlobal(
      "fetch",
      seeingFetch(() =>
        getupdatesBody([
          {
            message_id: "wx-mid-1",
            create_time_ms: 1766000000000,
            item_list: [{ type: 1, msg_id: "i-1", text_item: { text: "my IC is 900101-05-1234, call 012-345 6789" } }],
          },
        ])
      ).mock
    );
    const r = await syncWeChat(db as never, connection());
    expect(r).toEqual({ newItems: 1 });
    expect(insertedItems).toHaveLength(1);
    expect(insertedItems[0]).toMatchObject({ user_id: "user-1", connection_id: "conn-1", kind: "text" });
    expect(insertedItems[0].masked_text).toBe("my IC is [IC], call [PHONE]");
    expect(connectionUpdates.at(-1)?.patch).toMatchObject({ sync_cursor: "buf-next" });
  });

  it("sends getupdates to the bot's own stored baseurl with base_info", async () => {
    const { db } = fakeDb();
    const { calls, mock } = seeingFetch(() => getupdatesBody([]));
    vi.stubGlobal("fetch", mock);
    // a Tencent host in the sealed payload: the bot's own base
    const conn = connection({ sync_cursor: "cursor-made-up" });
    conn.token_encrypted = seal(
      JSON.stringify({ token: "made-up-bot-token", baseurl: "https://szextshort.weixin.qq.com" })
    );
    await syncWeChat(db as never, conn);
    const getupdates = callTo(calls, "getupdates");
    expect(getupdates.url.host).toBe("szextshort.weixin.qq.com");
    const body = JSON.parse(getupdates.body!);
    expect(body).toMatchObject({
      get_updates_buf: "cursor-made-up",
      base_info: { channel_version: "2.4.10", bot_agent: "BriefCheck" },
    });
    expect(getupdates.headers.AuthorizationType).toBe("ilink_bot_token");
    expect(getupdates.headers.Authorization).toContain("Bearer ");
    expect(getupdates.headers["X-WECHAT-UIN"]).toBeTruthy();
  });

  it("falls back to the default host when the stored baseurl is not a Tencent host", async () => {
    const { db } = fakeDb();
    const { calls, mock } = seeingFetch(() => getupdatesBody([]));
    vi.stubGlobal("fetch", mock);
    const conn = connection();
    // swap the sealed payload for one with a hostile baseurl
    conn.token_encrypted = seal(JSON.stringify({ token: "made-up-bot-token", baseurl: "https://evil.example.test" }));
    await syncWeChat(db as never, conn);
    expect(callTo(calls, "getupdates").url.host).toBe(new URL(ILINK_API_URL).host);
  });

  it("treats a getupdates timeout as no new messages, and stamps last_synced_at without touching the cursor", async () => {
    const { db, connectionUpdates } = fakeDb();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      })
    );
    const r = await syncWeChat(db as never, connection({ sync_cursor: "cursor-made-up" }));
    expect(r).toEqual({ newItems: 0 });
    // the poll ran, so the connection reads as synced, not "Not synced yet"
    // (live 5 Dec: an active connection never recorded a sync and the page
    // read that as failing); the cursor stays unchanged so nothing replays
    expect(connectionUpdates).toHaveLength(1);
    expect(connectionUpdates[0]).toMatchObject({
      patch: { last_synced_at: expect.any(String) },
      filters: [["id", "conn-1"]],
    });
    expect("sync_cursor" in connectionUpdates[0].patch).toBe(false);
  });

  it("downloads, decrypts and OCRs image items into masked inbox items", async () => {
    const { db, insertedItems } = fakeDb();
    const cdnUrl = "https://cdn.example.test/img-made-up";
    // PNG magic bytes so the MIME check picks image/png
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), PLAINTEXT]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.host === "cdn.example.test") {
        return new Response(new Uint8Array(encryptAesEcb(png, AES_KEY)));
      }
      if (url.pathname.endsWith("/chat/completions")) {
        return ocrResponse();
      }
      const body = JSON.stringify({
        ret: 0,
        msgs: [
          {
            message_id: "wx-mid-2",
            item_list: [
              { type: 2, msg_id: "i-2", image_item: { media: { full_url: cdnUrl, aes_key: AES_KEY.toString("base64") } } },
            ],
          },
        ],
        get_updates_buf: "buf-2",
      });
      return new Response(body, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const r = await syncWeChat(db as never, connection());
    expect(r).toEqual({ newItems: 1 });
    expect(insertedItems[0]).toMatchObject({ kind: "image", masked_text: "Client: RM500 for 1 video" });
    // the OCR call carried the decrypted image with the PNG mime type
    const ocrCall = fetchMock.mock.calls.find((c) =>
      new URL(String(c[0])).pathname.endsWith("/chat/completions")
    )!;
    const ocrBody = JSON.parse((ocrCall[1] as RequestInit).body as string);
    expect(ocrBody.messages[1].content[1].image_url.url).toBe(`data:image/png;base64,${png.toString("base64")}`);
  });

  it("uses the c2c download fallback and the plain bytes when there is no key", async () => {
    const { db, insertedItems } = fakeDb();
    const encryptedParam = "made-up-param";
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.host === "novac2c.cdn.weixin.qq.com") {
        expect(url.pathname).toBe("/c2c/download");
        expect(url.searchParams.get("encrypted_query_param")).toBe(encryptedParam);
        // no key: the CDN bytes are the plain image
        return new Response(new Uint8Array(PLAINTEXT));
      }
      if (url.pathname.endsWith("/chat/completions")) {
        return ocrResponse();
      }
      return getupdatesBody([
        {
          message_id: "wx-mid-4",
          item_list: [{ type: 2, msg_id: "i-4", image_item: { media: { encrypt_query_param: encryptedParam } } }],
        },
      ]);
    });
    vi.stubGlobal("fetch", fetchMock);
    const r = await syncWeChat(db as never, connection());
    expect(r).toEqual({ newItems: 1 });
    expect(insertedItems[0].kind).toBe("image");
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
        return getupdatesBody([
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
        ]);
      })
    );
    const r = await syncWeChat(db as never, connection());
    expect(r).toEqual({ newItems: 1 });
    expect(insertedItems[0]).toMatchObject({ kind: "file", masked_text: "price RM500" });
  });

  it("one broken item does not block the queue: good items stored, cursor saved", async () => {
    const { db, insertedItems, connectionUpdates } = fakeDb();
    const brokenUrl = "https://cdn.example.test/broken.png";
    const goodText = "text item that works";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        if (url.host === "cdn.example.test") {
          // the download itself fails for the image
          return new Response("gone", { status: 404 });
        }
        return getupdatesBody([
          {
            message_id: "wx-mid-5",
            item_list: [
              // the broken image comes first; the text must still be stored
              { type: 2, msg_id: "i-5", image_item: { media: { full_url: brokenUrl } } },
              { type: 1, msg_id: "i-6", text_item: { text: goodText } },
            ],
          },
        ]);
      })
    );
    const r = await syncWeChat(db as never, connection());
    expect(r).toEqual({ newItems: 1 });
    expect(insertedItems[0]).toMatchObject({ kind: "text", masked_text: goodText });
    expect(connectionUpdates.at(-1)?.patch).toMatchObject({ sync_cursor: "buf-next" });
  });

  it("a failed insert leaves the cursor unchanged (the batch retries)", async () => {
    const { db, connectionUpdates } = fakeDb();
    // the fake rejects rows without user_id; use a connection without one
    const conn = connection();
    (conn as Record<string, unknown>).user_id = undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        getupdatesBody([{ message_id: "wx-mid-6", item_list: [{ type: 1, text_item: { text: "hi" } }] }])
      )
    );
    const err = await syncWeChat(db as never, conn).catch((e) => e);
    // insertInboxItems falls back to insert() before 0010; that retry is the
    // one whose NOT NULL failure surfaces
    expect(String((err as Error)?.message)).toContain("user_id");
    expect(connectionUpdates).toHaveLength(0);
  });

  it("stores nothing and throws on an unknown token (session error)", async () => {
    const { db, insertedItems, connectionUpdates } = fakeDb();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        new URL(String(input)).pathname.includes("notifystart")
          ? new Response(JSON.stringify({ ret: 0 }))
          : new Response(JSON.stringify({ errcode: -14, errmsg: "session timeout" }))
      )
    );
    const err = await syncWeChat(db as never, connection()).catch((e) => e);
    expect((err as Error).message).toContain("getupdates");
    // the connection is marked error so she is prompted to reconnect
    expect(connectionUpdates.at(-1)?.patch).toMatchObject({ status: "error" });
    expect(insertedItems).toHaveLength(0);
  });

  it("marks the connection error and throws on ret 0 with errcode -14", async () => {
    const { db, insertedItems, connectionUpdates } = fakeDb();
    vi.stubGlobal(
      "fetch",
      seeingFetch((seen) =>
        seen.url.pathname.includes("notifystart")
          ? new Response(JSON.stringify({ ret: 0 }))
          : new Response(JSON.stringify({ ret: 0, errcode: -14 }))
      ).mock
    );
    const err = await syncWeChat(db as never, connection({ sync_cursor: "cursor-made-up" })).catch((e) => e);
    expect((err as Error).message).toContain("reconnect");
    expect(connectionUpdates.at(-1)?.patch).toEqual({ status: "error" });
    expect(insertedItems).toHaveLength(0);
    expect(connectionUpdates).toHaveLength(1);
  });

  it("marks the connection error and throws on ret -14 (no errcode)", async () => {
    const { db, insertedItems, connectionUpdates } = fakeDb();
    vi.stubGlobal(
      "fetch",
      seeingFetch((seen) =>
        seen.url.pathname.includes("notifystart")
          ? new Response(JSON.stringify({ ret: 0 }))
          : new Response(JSON.stringify({ ret: -14 }))
      ).mock
    );
    const err = await syncWeChat(db as never, connection({ sync_cursor: "cursor-made-up" })).catch((e) => e);
    expect((err as Error).message).toContain("reconnect");
    expect(connectionUpdates.at(-1)?.patch).toEqual({ status: "error" });
    // nothing stored and the cursor stays unchanged
    expect(insertedItems).toHaveLength(0);
    expect(connectionUpdates).toHaveLength(1);
  });

  it("throws on ret -2 without changing the connection status", async () => {
    const { db, insertedItems, connectionUpdates } = fakeDb();
    vi.stubGlobal(
      "fetch",
      seeingFetch((seen) =>
        seen.url.pathname.includes("notifystart")
          ? new Response(JSON.stringify({ ret: 0 }))
          : new Response(JSON.stringify({ ret: -2 }))
      ).mock
    );
    const err = await syncWeChat(db as never, connection({ sync_cursor: "cursor-made-up" })).catch((e) => e);
    expect((err as Error).message).toContain("getupdates");
    expect(connectionUpdates).toHaveLength(0);
    expect(insertedItems).toHaveLength(0);
  });

  it("skips media over 10 MB", async () => {
    const { db, insertedItems } = fakeDb();
    const bigUrl = "https://cdn.example.test/big.png";
    const big = Buffer.alloc(MAX_FILE_BYTES + 1, 0);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        if (url.host === "cdn.example.test") {
          return new Response(new Uint8Array(big));
        }
        return getupdatesBody([
          { message_id: "wx-mid-7", item_list: [{ type: 2, msg_id: "i-7", image_item: { media: { full_url: bigUrl } } }] },
        ]);
      })
    );
    const r = await syncWeChat(db as never, connection());
    expect(r).toEqual({ newItems: 0 });
    expect(insertedItems).toHaveLength(0);
  });

  it("a getupdates item id is stored as external_id (the dedupe key of 0010)", async () => {
    const { db, insertedItems } = fakeDb();
    vi.stubGlobal(
      "fetch",
      seeingFetch(() =>
        getupdatesBody([
          { message_id: "wx-mid-d1", item_list: [{ type: 1, msg_id: "i-d1", text_item: { text: "hi twice" } }] },
        ])
      ).mock
    );
    await syncWeChat(db as never, connection());
    expect(insertedItems[0]).toMatchObject({ external_id: "i-d1" });
  });

  it("with no item id, the message id plus the item index is the external_id", async () => {
    const { db, insertedItems } = fakeDb();
    vi.stubGlobal(
      "fetch",
      seeingFetch(() =>
        getupdatesBody([
          {
            message_id: "wx-mid-d6",
            item_list: [{ type: 1, text_item: { text: "first" } }, { type: 1, text_item: { text: "second" } }],
          },
        ])
      ).mock
    );
    await syncWeChat(db as never, connection());
    expect(insertedItems.map((r) => r.external_id)).toEqual(["wx-mid-d6#0", "wx-mid-d6#1"]);
  });

  it("with no item id and no message id, the hash fallback is stable", async () => {
    const { db, insertedItems } = fakeDb();
    vi.stubGlobal(
      "fetch",
      seeingFetch(() =>
        getupdatesBody([
          {
            create_time_ms: 1766000000000,
            from_user_id: "wx-user-77",
            item_list: [{ type: 1, text_item: { text: "no ids at all" } }],
          },
        ])
      ).mock
    );
    await syncWeChat(db as never, connection());
    expect(String(insertedItems[0].external_id)).toMatch(/^wx-[0-9a-f]{32}$/);
    // the sender is kept, so the inbox shows one card per sender
    expect(insertedItems[0].sender).toBe("wx-user-77");
    const first = String(insertedItems[0].external_id);
    await syncWeChat(db as never, connection());
    expect(insertedItems).toHaveLength(1);
    expect(String(insertedItems[0].external_id)).toBe(first);
  });

  it("the same getupdates batch synced twice leaves ONE inbox item", async () => {
    const { db, insertedItems } = fakeDb();
    const batch = () =>
      getupdatesBody([
        { message_id: "wx-mid-d2", item_list: [{ type: 1, msg_id: "i-d2", text_item: { text: "hello again" } }] },
      ]);
    vi.stubGlobal(
      "fetch",
      seeingFetch((seen) =>
        seen.url.pathname.includes("notifystart") ? new Response(JSON.stringify({ ret: 0 })) : batch()
      ).mock
    );
    // two syncs back to back: the second re-reads the feed before the first
    // saved its cursor (exactly what two concurrent syncs do)
    await syncWeChat(db as never, connection());
    await syncWeChat(db as never, connection());
    expect(insertedItems).toHaveLength(1);
  });

  it("two syncs started together (Promise.all) leave ONE inbox item", async () => {
    const { db, insertedItems } = fakeDb();
    const batch = () =>
      getupdatesBody([
        { message_id: "wx-mid-d3", item_list: [{ type: 1, msg_id: "i-d3", text_item: { text: "racing syncs" } }] },
      ]);
    vi.stubGlobal(
      "fetch",
      seeingFetch((seen) =>
        seen.url.pathname.includes("notifystart") ? new Response(JSON.stringify({ ret: 0 })) : batch()
      ).mock
    );
    await Promise.all([syncWeChat(db as never, connection()), syncWeChat(db as never, connection())]);
    expect(insertedItems).toHaveLength(1);
  });

  it("a half-applied 0010 (column but no unique constraint) degrades to the plain insert", async () => {
    // PostgREST's upsert would fail with Postgres's "no unique or exclusion
    // constraint matching the ON CONFLICT specification" — the app must fall
    // back, not break the WeChat sync for everyone
    const { db, insertedItems } = fakeDb();
    const from = db.from;
    db.from = (table: string) => {
      const obj = from(table) as Record<string, unknown>;
      if (table === "inbox_items") {
        obj.upsert = vi.fn(() => ({
          then: (onOk: (v: unknown) => void) =>
            Promise.resolve({
              data: null,
              error: {
                message: 'there is no unique or exclusion constraint matching the ON CONFLICT specification',
                code: "42P10",
              },
            }).then(onOk),
        }));
      }
      return obj;
    };
    vi.stubGlobal(
      "fetch",
      seeingFetch(() =>
        getupdatesBody([
          { message_id: "wx-mid-d7", item_list: [{ type: 1, msg_id: "i-d7", text_item: { text: "half applied" } }] },
        ])
      ).mock
    );
    const r = await syncWeChat(db as never, connection());
    expect(r).toEqual({ newItems: 1 });
    expect(insertedItems).toHaveLength(1);
  });

  it("before 0010 (no external_id column) the insert falls back and still stores", async () => {
    // a db whose inbox_items has no external_id column: every insert naming
    // it fails with a column error, the retry without it lands
    const { db, insertedItems } = fakeDb();
    const from = db.from;
    const insertOf = (table: string) => from(table).insert as (rows: unknown) => unknown;
    db.from = (table: string) => {
      const obj = from(table) as Record<string, unknown>;
      if (table === "inbox_items") {
        obj.upsert = vi.fn((rows: Record<string, unknown>[]) => {
          if (rows.some((r) => "external_id" in r)) {
            return {
              then: (onOk: (v: unknown) => void) =>
                Promise.resolve({
                  data: null,
                  error: { message: 'column "external_id" of relation "inbox_items" does not exist', code: "42703" },
                }).then(onOk),
            };
          }
          return insertOf(table)(rows);
        });
      }
      return obj;
    };
    vi.stubGlobal(
      "fetch",
      seeingFetch(() =>
        getupdatesBody([
          { message_id: "wx-mid-d5", item_list: [{ type: 1, msg_id: "i-d5", text_item: { text: "old schema" } }] },
        ])
      ).mock
    );
    const r = await syncWeChat(db as never, connection());
    expect(r).toEqual({ newItems: 1 });
    expect(insertedItems).toHaveLength(1);
    expect(insertedItems[0]).not.toHaveProperty("external_id");
  });
});
