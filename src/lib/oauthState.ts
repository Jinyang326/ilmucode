/**
 * The state parameter of the OAuth redirect: an HMAC (with CONNECTION_SECRET)
 * of the user id plus a 10-minute expiry, so the callback can prove the
 * signed-in user started the flow. No ids or secrets are ever logged.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

const TTL_MS = 10 * 60_000;

function connectionSecret(): Buffer {
  const raw = process.env.CONNECTION_SECRET;
  if (!raw) throw new Error("CONNECTION_SECRET is not set");
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("CONNECTION_SECRET must be 32 bytes encoded as base64");
  return key;
}

function sign(payload: string): string {
  return createHmac("sha256", connectionSecret()).update(payload).digest("base64url");
}

/** The state for a user starting a connect flow now. */
export function createOAuthState(userId: string): string {
  const payload = `${userId}.${Date.now() + TTL_MS}`;
  return `${payload}.${sign(payload)}`;
}

/**
 * Verify a state value: the signature must match (timing-safe) and the expiry
 * must still be in the future. Returns the user id it was issued to.
 * Format: "<userId>.<expiryMs>.<signature>"; the signature covers the first two.
 */
export function verifyOAuthState(state: string): string {
  const idx = state.indexOf(".");
  const last = state.lastIndexOf(".");
  if (idx === -1 || last === idx) throw new Error("state is malformed");
  const userId = state.slice(0, idx);
  const expiry = state.slice(idx + 1, last);
  const signature = state.slice(last + 1);
  if (!userId || !expiry || !signature) throw new Error("state is malformed");

  const payload = `${userId}.${expiry}`;
  const expected = sign(payload);
  const given = Buffer.from(signature);
  const want = Buffer.from(expected);
  if (given.length !== want.length || !timingSafeEqual(given, want)) {
    throw new Error("state check failed");
  }
  const expiryMs = Number(expiry);
  if (!Number.isFinite(expiryMs) || expiryMs < Date.now()) {
    throw new Error("state has expired");
  }
  return userId;
}
