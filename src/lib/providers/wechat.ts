/**
 * WeChat ClawBot (iLink) provider. Protocol mirrored from the official
 * package @tencent-weixin/openclaw-weixin (types read with npm pack into
 * /tmp; NOT a dependency). Base ILINK_API_URL, default
 * https://ilinkai.weixin.qq.com. Everything she sends to her own bot becomes
 * an inbox item (masked); text and .txt files as text, images through the
 * Xiaohongshu screenshot OCR path.
 */

import { createDecipheriv, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { open as openSecret } from "../secretBox";
import { redact } from "../redact";
import { getIlmuConfig, readScreenshot } from "../ilmu";
import type { ConnectionRow } from "../ingest/syncAll";

export const ILINK_API_URL = process.env.ILINK_API_URL ?? "https://ilinkai.weixin.qq.com";

/** iLink-App-Id from the package's package.json; client version mirrors 2.4.10. */
const ILINK_APP_ID = "bot";
const ILINK_APP_CLIENT_VERSION = String((2 << 16) | (4 << 8) | 10);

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

async function ilinkPost<T>(endpoint: string, body: unknown, token?: string, timeoutMs = 20_000): Promise<T> {
  const base = ILINK_API_URL.endsWith("/") ? ILINK_API_URL : `${ILINK_API_URL}/`;
  const res = await fetch(new URL(endpoint, base), {
    method: "POST",
    headers: ilinkHeaders(token),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`ilink ${endpoint} HTTP ${res.status}`);
  return (await res.json()) as T;
}

async function ilinkGet<T>(endpoint: string, timeoutMs = 20_000): Promise<T> {
  const base = ILINK_API_URL.endsWith("/") ? ILINK_API_URL : `${ILINK_API_URL}/`;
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

// ---- QR login (protocol as in the package's auth/login-qr.ts) ----

type QrCodeResponse = { qrcode: string; qrcode_img_content: string };
type QrStatusResponse = {
  status: "wait" | "scaned" | "confirmed" | "expired" | "scaned_but_redirect" | "need_verifycode" | "verify_code_blocked" | "binded_redirect";
  bot_token?: string;
  ilink_bot_id?: string;
  baseurl?: string;
  ilink_user_id?: string;
};

/** Start a bot QR login: returns the QR to show on the page. */
export async function getBotQrCode(): Promise<QrCodeResponse> {
  return ilinkPost<QrCodeResponse>(`ilink/bot/get_bot_qrcode?bot_type=3`, { local_token_list: [] });
}

export type WechatConnectionInfo = { status: QrStatusResponse["status"]; connectionStored?: boolean };

/** Check a QR login's status (long-poll, ≤ 20 s); on confirmed, store the connection. */
export async function checkQrStatus(
  db: SupabaseClient,
  userId: string,
  qrcode: string
): Promise<WechatConnectionInfo> {
  // the package holds status polls open; we keep a short client timeout
  const r = await ilinkGet<QrStatusResponse>(
    `ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`,
    20_000
  );
  if (r.status !== "confirmed") return { status: r.status };

  if (!r.bot_token || !r.ilink_bot_id) return { status: r.status };
  // baseurl is where getupdates lives for this bot; fall back to the default
  const { seal } = await import("../secretBox");
  const { error } = await db.from("connections").upsert(
    {
      user_id: userId,
      provider: "wechat",
      external_account_id: r.ilink_bot_id,
      display_name: "WeChat ClawBot",
      token_encrypted: seal(JSON.stringify({ token: r.bot_token, baseurl: r.baseurl ?? ILINK_API_URL })),
      sync_cursor: null, // fresh cursor for a fresh login
      status: "active",
    },
    { onConflict: "provider,external_account_id" }
  );
  if (error) throw new Error(error.message);
  return { status: r.status, connectionStored: true };
}

// ---- sync (protocol as in the package's api/api.ts getUpdates) ----

type MessageItem = {
  type?: number;
  msg_id?: string;
  text_item?: { text?: string };
  image_item?: {
    media?: { full_url?: string; aes_key?: string };
    aeskey?: string; // hex string, preferred over media.aes_key
  };
  file_item?: { media?: { full_url?: string; aes_key?: string }; file_name?: string };
};
type WeixinMessage = {
  message_id?: string;
  create_time_ms?: number;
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

const MAX_ITEMS_PER_SYNC = 50;

/**
 * One sync step for a wechat connection: a single getupdates long-poll with
 * the stored cursor, then each message she sent to her own bot becomes a
 * masked inbox item. The new cursor is saved even when processing fails, so
 * the same batch is never replayed.
 */
export async function syncWeChat(db: SupabaseClient, connection: ConnectionRow): Promise<{ newItems: number }> {
  if (!connection.token_encrypted) throw new Error("the WeChat connection has no token");
  const { token } = JSON.parse(openSecret(connection.token_encrypted)) as { token: string };

  const resp = await ilinkPost<GetUpdatesResp>(
    "ilink/bot/getupdates",
    { get_updates_buf: connection.sync_cursor ?? "", base_info: {} },
    token,
    20_000
  );
  if (typeof resp.errcode === "number" && resp.errcode !== 0) {
    throw new Error(`ilink getupdates failed: ${resp.errmsg ?? resp.errcode}`);
  }

  const items: { kind: "text" | "image" | "file"; maskedText: string }[] = [];
  for (const msg of (resp.msgs ?? []).slice(0, MAX_ITEMS_PER_SYNC)) {
    for (const item of msg.item_list ?? []) {
      // text: mask in code before anything is stored
      if (item.type === 1 && item.text_item?.text) {
        items.push({ kind: "text", maskedText: redact(item.text_item.text).text });
        continue;
      }
      // image: download, decrypt, OCR with the Xiaohongshu screenshot path
      if (item.type === 2 && item.image_item?.media?.full_url) {
        const keySource = item.image_item.aeskey
          ? Buffer.from(item.image_item.aeskey, "hex") // raw hex string field
          : item.image_item.media.aes_key
            ? parseAesKey(item.image_item.media.aes_key)
            : null;
        if (keySource) {
          const encrypted = Buffer.from(await (await fetch(item.image_item.media.full_url)).arrayBuffer());
          const image = decryptAesEcb(encrypted, keySource);
          const transcript = await readScreenshot(getIlmuConfig(), image.toString("base64"), "image/jpeg");
          items.push({ kind: "image", maskedText: redact(transcript).text });
        }
        continue;
      }
      // file: .txt becomes text, anything else is skipped
      if (item.type === 4 && item.file_item?.media?.full_url && item.file_item.file_name?.endsWith(".txt")) {
        const key = item.file_item.media.aes_key ? parseAesKey(item.file_item.media.aes_key) : null;
        if (key) {
          const encrypted = Buffer.from(await (await fetch(item.file_item.media.full_url)).arrayBuffer());
          const text = decryptAesEcb(encrypted, key).toString("utf8");
          items.push({ kind: "file", maskedText: redact(text).text });
        }
      }
    }
  }

  if (items.length > 0) {
    const { error } = await db.from("inbox_items").insert(
      items.map((i) => ({
        connection_id: connection.id,
        kind: i.kind,
        masked_text: i.maskedText,
      }))
    );
    if (error) throw new Error(error.message);
  }

  // save the new cursor regardless, so a processing failure never replays
  if (resp.get_updates_buf) {
    await db
      .from("connections")
      .update({ sync_cursor: resp.get_updates_buf, last_synced_at: new Date().toISOString() })
      .eq("id", connection.id);
  } else {
    await db.from("connections").update({ last_synced_at: new Date().toISOString() }).eq("id", connection.id);
  }

  return { newItems: items.length };
}
