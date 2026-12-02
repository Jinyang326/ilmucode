/**
 * AES-256-GCM sealing for provider tokens, with the key from CONNECTION_SECRET
 * (32 bytes, base64). Tokens are stored only sealed and never sent to the
 * browser; open() is server-side only.
 */

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const KEY_LENGTH = 32;

function connectionKey(): Buffer {
  const raw = process.env.CONNECTION_SECRET;
  if (!raw) throw new Error("CONNECTION_SECRET is not set");
  const key = Buffer.from(raw, "base64");
  if (key.length !== KEY_LENGTH) {
    throw new Error("CONNECTION_SECRET must be 32 bytes encoded as base64");
  }
  return key;
}

/** Seal plaintext into "v1.<iv>.<tag>.<ciphertext>", all base64. */
export function seal(text: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", connectionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64"), tag.toString("base64"), ciphertext.toString("base64")].join(".");
}

/** Open a sealed value; throws when the key or the sealed text is wrong. */
export function open(sealed: string): string {
  const parts = sealed.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("malformed sealed value");
  const [, ivB64, tagB64, dataB64] = parts;
  let iv: Buffer, tag: Buffer, data: Buffer;
  try {
    iv = Buffer.from(ivB64, "base64");
    tag = Buffer.from(tagB64, "base64");
    data = Buffer.from(dataB64, "base64");
  } catch {
    throw new Error("malformed sealed value");
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", connectionKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    // wrong key or tampered text: GCM's auth check fails
    throw new Error("could not open the sealed value (wrong key or tampered)");
  }
}
