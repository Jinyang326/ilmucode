/**
 * WeChat ClawBot (iLink) provider. Protocol mirrored from the official
 * package @tencent-weixin/openclaw-weixin (types read with npm pack into
 * /tmp; NOT a dependency). Base ILINK_API_URL, default
 * https://ilinkai.weixin.qq.com. Everything she sends to her own bot becomes
 * an inbox item (masked); text and .txt files as text, images through the
 * Xiaohongshu screenshot OCR path. A getupdates that times out means "no new
 * messages" (the package treats it the same), so the page-load sync stays
 * fast.
 */

import { createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { open as openSecret, seal } from "../secretBox";
import { redact } from "../redact";
import { getIlmuConfig, readScreenshot } from "../ilmu";
import { ownedByAnotherUser } from "../connectionOwner";
import type { ConnectionRow } from "../ingest/syncAll";

export const ILINK_API_URL = process.env.ILINK_API_URL ?? "https://ilinkai.weixin.qq.com";

/** iLink-App-Id from the package's package.json; client version mirrors 2.4.10. */
const ILINK_APP_ID = "bot";
const ILINK_APP_CLIENT_VERSION = String((2 << 16) | (4 << 8) | 10);
const CHANNEL_VERSION = "2.4.10";

/** Sent with getupdates and notifystart, as in the package's channel. */
const BASE_INFO = { channel_version: CHANNEL_VERSION, bot_agent: "BriefCheck" };

/** The package holds getupdates open up to ~35 s; we give up sooner. */
const GETUPDATES_TIMEOUT_MS = 8_000;
/** iLink holds get_qrcode_status open ~34 s before answering "wait" (measured
 * 4 Dec), so the poll must outwait it or every waiting check turns into a 500. */
const QR_STATUS_TIMEOUT_MS = 35_000;
const CDN_TIMEOUT_MS = 20_000;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** QR status poll timeout on the client side, as in the package. */
const MAX_ITEMS_PER_SYNC = 50;

/** X-WECHAT-UIN: random uint32 -> decimal string -> base64 (as in the package). */
function randomWechatUin(): string {
  const uint32 = randomBytes(4).readUInt32BE(0);
  return Buffer.from(String(uint32), "utf-8").toString("base64");
}

function ilinkHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "iLink-App-Id": ILINK_APP_ID,
    "iLink-App-ClientVersion": ILINK_APP_CLIENT_VERSION,
    AuthorizationType: "ilink_bot_token",
    "X-WECHAT-UIN": randomWechatUin(),
  };
  if (token?.trim()) headers.Authorization = `Bearer ${token.trim()}`;
  return headers;
}

/**
 * An iLink host we are willing to talk to: https and a Tencent domain, so a
 * redirected baseurl or host can never point us at an arbitrary server.
 * wechat.com is Tencent's overseas domain: international accounts get their
 * QR login redirected to an IDC under it (e.g. ilinkai.wechat.com).
 */
export function isAllowedIlinkHost(url: string): boolean {
  try {
    const parsed = new URL(url);
    const { hostname } = parsed;
    return (
      parsed.protocol === "https:" &&
      (hostname === "weixin.qq.com" ||
        hostname === "qq.com" ||
        hostname === "wechat.com" ||
        hostname.endsWith(".weixin.qq.com") ||
        hostname.endsWith(".qq.com") ||
        hostname.endsWith(".wechat.com"))
    );
  } catch {
    return false;
  }
}

/** The bot's own API base: the stored baseurl when it is an allowed host. */
function botBaseUrl(stored?: string): string {
  if (stored && isAllowedIlinkHost(stored)) return stored.endsWith("/") ? stored : `${stored}/`;
  return ILINK_API_URL.endsWith("/") ? ILINK_API_URL : `${ILINK_API_URL}/`;
}

async function ilinkPost<T>(
  base: string,
  endpoint: string,
  body: unknown,
  token?: string,
  timeoutMs = 20_000
): Promise<T> {
  const res = await fetch(new URL(endpoint, base), {
    method: "POST",
    headers: ilinkHeaders(token),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`ilink ${endpoint} HTTP ${res.status}`);
  return (await res.json()) as T;
}

async function ilinkGet<T>(base: string, endpoint: string, timeoutMs = 20_000): Promise<T> {
  const res = await fetch(new URL(endpoint, base), {
    method: "GET",
    headers: {
      "iLink-App-Id": ILINK_APP_ID,
      "iLink-App-ClientVersion": ILINK_APP_CLIENT_VERSION,
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`ilink ${endpoint} HTTP ${res.status}`);
  return (await res.json()) as T;
}

/**
 * Tell the bot a channel started (as the package does on every start).
 * Best-effort like the package: a failure is only logged, never thrown.
 */
async function notifyStart(base: string, token: string): Promise<void> {
  try {
    const r = await ilinkPost<{ ret?: number; errmsg?: string }>(
      base,
      "ilink/bot/msg/notifystart",
      { base_info: BASE_INFO },
      token,
      10_000
    );
    if (typeof r.ret === "number" && r.ret !== 0) {
      console.error(`wechat notifystart failed: ${r.errmsg ?? r.ret}`);
    }
  } catch (e) {
    console.error(`wechat notifystart failed: ${(e as Error).message}`);
  }
}

// ---- QR login (protocol as in the package's auth/login-qr.ts) ----

type QrCodeResponse = { qrcode: string; qrcode_img_content: string };
type QrStatusResponse = {
  status: "wait" | "scaned" | "confirmed" | "expired" | "scaned_but_redirect" | "need_verifycode" | "verify_code_blocked" | "binded_redirect";
  bot_token?: string;
  ilink_bot_id?: string;
  baseurl?: string;
  ilink_user_id?: string;
  redirect_host?: string;
};

/** Start a bot QR login: returns the QR to show on the page. */
export async function getBotQrCode(): Promise<QrCodeResponse> {
  return ilinkPost<QrCodeResponse>(botBaseUrl(), "ilink/bot/get_bot_qrcode?bot_type=3", {
    local_token_list: [],
  });
}

export type WechatConnectionInfo = {
  status: QrStatusResponse["status"] | "owned_by_another_user";
  connectionStored?: boolean;
  /** the host later status polls must use (scaned_but_redirect) */
  redirectHost?: string;
};

/**
 * Check a QR login's status (long-poll, ≤ 35 s). `host` is the redirect host
 * a previous poll returned. On confirmed, store the connection with the bot's
 * own baseurl and revoke the user's older WeChat connections (a re-scan
 * replaces them; their notes stay) — unless `keepOthers` is set: "Add
 * another account" keeps her other WeChat connections working. Defence in depth: a bot id another user
 * already owns (whatever that row's status) stores nothing and revokes
 * nothing — the status "owned_by_another_user" tells the UI why.
 */
export async function checkQrStatus(
  db: SupabaseClient,
  userId: string,
  qrcode: string,
  opts: { host?: string; verifyCode?: string; keepOthers?: boolean } = {}
): Promise<WechatConnectionInfo> {
  const base = opts.host ? (opts.host.endsWith("/") ? opts.host : `${opts.host}/`) : botBaseUrl();
  let endpoint = `ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`;
  if (opts.verifyCode) endpoint += `&verify_code=${encodeURIComponent(opts.verifyCode)}`;
  const r = await ilinkGet<QrStatusResponse>(base, endpoint, QR_STATUS_TIMEOUT_MS);

  if (r.status === "scaned_but_redirect" && r.redirect_host) {
    return { status: r.status, redirectHost: `https://${r.redirect_host}` };
  }
  if (r.status !== "confirmed") return { status: r.status };

  if (!r.bot_token || !r.ilink_bot_id) return { status: r.status };
  // defence in depth (bot ids are new per scan, but a stored bot id must
  // stay with its owner): never store, never revoke, when the bot id
  // belongs to another user
  if (await ownedByAnotherUser(db, "wechat", r.ilink_bot_id, userId)) {
    return { status: "owned_by_another_user" };
  }
  const { error } = await db.from("connections").upsert(
    {
      user_id: userId,
      provider: "wechat",
      external_account_id: r.ilink_bot_id,
      display_name: "WeChat ClawBot",
      token_encrypted: seal(
        JSON.stringify({ token: r.bot_token, baseurl: r.baseurl ?? ILINK_API_URL })
      ),
      sync_cursor: null, // fresh cursor for a fresh login
      status: "active",
    },
    { onConflict: "provider,external_account_id" }
  );
  if (error) throw new Error(error.message);
  // a fresh login supersedes this user's other WeChat connections (a
  // re-scan after "session expired"): they are marked revoked, never
  // deleted — their inbox_items cascade on delete, and her unassigned
  // notes must stay. "revoked" is in the 0003 status check constraint.
  if (!opts.keepOthers) {
    const { error: revokeError } = await db
      .from("connections")
      .update({ status: "revoked" })
      .eq("user_id", userId)
      .eq("provider", "wechat")
      .neq("external_account_id", r.ilink_bot_id);
    if (revokeError) throw new Error(revokeError.message);
  }
  // as in the package: the channel tells the bot it started; best-effort
  await notifyStart(botBaseUrl(r.baseurl), r.bot_token);
  return { status: r.status, connectionStored: true };
}

// ---- sync (protocol as in the package's api/api.ts getUpdates) ----

type CdnMedia = { full_url?: string; aes_key?: string; encrypt_query_param?: string };
type MessageItem = {
  type?: number;
  msg_id?: string;
  text_item?: { text?: string };
  image_item?: { media?: CdnMedia; aeskey?: string };
  file_item?: { media?: CdnMedia; file_name?: string };
};
type WeixinMessage = {
  message_id?: string;
  create_time_ms?: number;
  /** the sender's id, when iLink names one (message-level, not per item) */
  from_user_id?: string;
  item_list?: MessageItem[];
};
type GetUpdatesResp = {
  ret?: number;
  errcode?: number;
  errmsg?: string;
  msgs?: WeixinMessage[];
  get_updates_buf?: string;
};

/** AES-128-ECB as in the package's cdn/aes-ecb.ts (PKCS7 padding). */
function decryptAesEcb(ciphertext: Buffer, key: Buffer): Buffer {
  const decipher = createDecipheriv("aes-128-ecb", key, null);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/** Parse the CDN aes_key: base64(raw 16 bytes) or base64(hex of 16 bytes). */
function parseAesKey(aesKeyBase64: string): Buffer {
  const decoded = Buffer.from(aesKeyBase64, "base64");
  if (decoded.length === 16) return decoded;
  if (decoded.length === 32 && /^[0-9a-fA-F]{32}$/.test(decoded.toString("ascii"))) {
    return Buffer.from(decoded.toString("ascii"), "hex");
  }
  throw new Error("aes_key must decode to 16 raw bytes or a 32-char hex string");
}

/** PNG magic bytes 89 50 4E 47; everything else is treated as JPEG. */
function imageMime(bytes: Buffer): string {
  return bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    ? "image/png"
    : "image/jpeg";
}

/** The CDN download URL: media.full_url, else the package's c2c fallback. */
function cdnUrl(media: CdnMedia): string | null {
  if (media.full_url) return media.full_url;
  if (media.encrypt_query_param) {
    return `https://novac2c.cdn.weixin.qq.com/c2c/download?encrypted_query_param=${encodeURIComponent(media.encrypt_query_param)}`;
  }
  return null;
}

/** Download CDN bytes; returns null for an oversize file. */
async function downloadCdn(url: string): Promise<Buffer | null> {
  const res = await fetch(url, { signal: AbortSignal.timeout(CDN_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`cdn download HTTP ${res.status}`);
  const contentLength = Number(res.headers.get("content-length") ?? 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_FILE_BYTES) return null;
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > MAX_FILE_BYTES) return null;
  return bytes;
}

/**
 * The stable external id of one inbox item: the item's own id, else the
 * message's id with the item's position ("mid#0"), else a hash of the
 * message's identity (who sent it, when, what it holds). Two syncs reading
 * the same message compute the same id, so the unique key dedupes them.
 */
function itemId(msg: WeixinMessage, item: MessageItem, itemIndex: number): string {
  if (item.msg_id) return item.msg_id;
  if (msg.message_id) return `${msg.message_id}#${itemIndex}`;
  return stableItemId(msg, item);
}

/**
 * A stable id for an item iLink gave no id at all: a hash of the message's
 * own identity. from_user_id is a message-level field, so it is read here
 * from the message, not the item.
 */
function stableItemId(msg: WeixinMessage, item: MessageItem): string {
  const who = msg.from_user_id ?? "";
  const when = String(msg.create_time_ms ?? "");
  const what = item.text_item?.text ?? item.file_item?.file_name ?? item.image_item?.media?.full_url ?? "";
  return `wx-${createHash("sha256").update(`${who}|${when}|${what}`).digest("hex").slice(0, 32)}`;
}

/**
 * Insert inbox items with their external id, deduped by the unique key
 * (migration 0010): two syncs running at the same time both read the feed
 * before either saves its cursor, and only one of the inserts lands.
 * Before 0010 the column does not exist: the insert is retried without
 * external_id (same pattern as insertTerms / insertMessages). Each item also
 * keeps its sender (migration 0012); before 0012 it is inserted without.
 */
async function insertInboxItems(
  db: SupabaseClient,
  connection: ConnectionRow,
  items: { kind: "text" | "image" | "file"; maskedText: string; externalId: string; sender?: string | null }[]
): Promise<void> {
  type Row = Record<string, unknown>;
  const without = (rows: Row[], column: string): Row[] =>
    rows.map((r) => {
      const copy = { ...r };
      delete copy[column];
      return copy;
    });
  const upsert = (rows: Row[]) =>
    db.from("inbox_items").upsert(rows, { onConflict: "connection_id,external_id", ignoreDuplicates: true });

  let rows: Row[] = items.map((i) => ({
    user_id: connection.user_id,
    connection_id: connection.id,
    kind: i.kind,
    masked_text: i.maskedText,
    external_id: i.externalId,
    sender: i.sender ?? null,
  }));

  let { error } = await upsert(rows);
  if (!error) return;

  // before 0012 (no sender column): the same insert without it — the inbox
  // then groups those items per connection
  if (/sender/i.test(error.message)) {
    rows = without(rows, "sender");
    ({ error } = await upsert(rows));
    if (!error) return;
  }

  // before 0010 (no external_id column), or a half-applied 0010 (the column
  // exists but the unique constraint does not, so Postgres cannot infer the
  // ON CONFLICT target): fall back to the plain insert
  if (!/external_id|inbox_items_connection_external|unique or exclusion constraint/i.test(error.message)) {
    // a real storage error: the cursor stays unchanged, the next sync retries
    throw new Error(error.message);
  }
  // before 0010: no external_id column, no unique key — nothing to dedupe on
  let plain = without(rows, "external_id");
  let retry = await db.from("inbox_items").insert(plain);
  if (retry.error && /sender/i.test(retry.error.message)) {
    plain = without(plain, "sender");
    retry = await db.from("inbox_items").insert(plain);
  }
  if (retry.error) throw new Error(retry.error.message);
}

/**
 * One sync step for a wechat connection: a single getupdates poll with the
 * stored cursor (8 s; a timeout means "no new messages", like the package),
 * then each item she sent to her own bot becomes a masked inbox item. A
 * broken item is skipped without blocking the queue; the cursor is saved
 * after the good items are inserted, so nothing replays.
 */
export async function syncWeChat(db: SupabaseClient, connection: ConnectionRow): Promise<{ newItems: number }> {
  if (!connection.token_encrypted) throw new Error("the WeChat connection has no token");
  const { token, baseurl } = JSON.parse(openSecret(connection.token_encrypted)) as {
    token: string;
    baseurl?: string;
  };
  const base = botBaseUrl(baseurl);

  // as in the package: tell the bot the channel started before polling
  await notifyStart(base, token);

  let resp: GetUpdatesResp;
  try {
    resp = await ilinkPost<GetUpdatesResp>(
      base,
      "ilink/bot/getupdates",
      {
        get_updates_buf: connection.sync_cursor ?? "",
        base_info: BASE_INFO,
      },
      token,
      GETUPDATES_TIMEOUT_MS
    );
  } catch (e) {
    // the server holds the poll open when nothing is new: not an error
    if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) {
      // the poll DID run: stamp the connection so a working one with nothing
      // new reads as synced (syncedAgo), not "Not synced yet" — the cursor
      // stays unchanged, so nothing replays on the next poll
      await db
        .from("connections")
        .update({ last_synced_at: new Date().toISOString() })
        .eq("id", connection.id);
      return { newItems: 0 };
    }
    throw e;
  }
  // the package treats the reply as failed when ret OR errcode is non-zero
  const failed =
    (typeof resp.ret === "number" && resp.ret !== 0) || (typeof resp.errcode === "number" && resp.errcode !== 0);
  if (failed) {
    if (resp.ret === -14 || resp.errcode === -14) {
      // the bot token is stale: mark the connection so she can reconnect
      await db.from("connections").update({ status: "error" }).eq("id", connection.id);
      throw new Error("ilink getupdates failed: WeChat session expired, reconnect WeChat");
    }
    const code = (typeof resp.ret === "number" && resp.ret !== 0) ? resp.ret : resp.errcode;
    throw new Error(`ilink getupdates failed: ${resp.errmsg ?? code}`);
  }

  const items: { kind: "text" | "image" | "file"; maskedText: string; externalId: string; sender: string | null }[] = [];
  for (const msg of (resp.msgs ?? []).slice(0, MAX_ITEMS_PER_SYNC)) {
    for (const [itemIndex, item] of (msg.item_list ?? []).entries()) {
      try {
        // the item's stable id for dedupe: the item's own id, else the
        // message's id with the item's position, else a hash of what makes
        // the item itself (who, when, what)
        const externalId = itemId(msg, item, itemIndex);
        // who sent it to the ClawBot: the inbox shows one card per sender
        const sender = msg.from_user_id ?? null;
        // text: mask in code before anything is stored
        if (item.type === 1 && item.text_item?.text) {
          items.push({ kind: "text", maskedText: redact(item.text_item.text).text, externalId, sender });
          continue;
        }
        // image: download, decrypt, OCR with the Xiaohongshu screenshot path
        if (item.type === 2 && item.image_item) {
          const media = item.image_item.media ?? {};
          const url = cdnUrl(media);
          if (!url) continue;
          const bytes = await downloadCdn(url);
          if (!bytes) continue;
          // no key: the CDN bytes are the plain image
          const key = item.image_item.aeskey
            ? Buffer.from(item.image_item.aeskey, "hex")
            : media.aes_key
              ? parseAesKey(media.aes_key)
              : null;
          const image = key ? decryptAesEcb(bytes, key) : bytes;
          const transcript = await readScreenshot(getIlmuConfig(), image.toString("base64"), imageMime(image));
          items.push({ kind: "image", maskedText: redact(transcript).text, externalId, sender });
          continue;
        }
        // file: .txt becomes text, anything else is skipped
        if (item.type === 4 && item.file_item?.file_name?.endsWith(".txt") && item.file_item.media) {
          const url = cdnUrl(item.file_item.media);
          if (!url) continue;
          const bytes = await downloadCdn(url);
          if (!bytes) continue;
          const key = item.file_item.media.aes_key ? parseAesKey(item.file_item.media.aes_key) : null;
          const text = (key ? decryptAesEcb(bytes, key) : bytes).toString("utf8");
          items.push({ kind: "file", maskedText: redact(text).text, externalId, sender });
        }
      } catch (e) {
        // one broken item must not block the queue; log without content
        console.error(`wechat sync: skipped an item: ${(e as Error).message}`);
      }
    }
  }

  if (items.length > 0) {
    await insertInboxItems(db, connection, items);
  }

  // save the new cursor after a good insert, so nothing replays
  await db
    .from("connections")
    .update({
      sync_cursor: resp.get_updates_buf ?? connection.sync_cursor,
      last_synced_at: new Date().toISOString(),
    })
    .eq("id", connection.id);

  return { newItems: items.length };
}
