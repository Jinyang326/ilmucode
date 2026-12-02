import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createHmac } from "node:crypto";
import { createOAuthState, verifyOAuthState } from "./oauthState";

const KEY = Buffer.from(new Uint8Array(32).fill(5)).toString("base64");

beforeEach(() => {
  process.env.CONNECTION_SECRET = KEY;
});

afterEach(() => {
  delete process.env.CONNECTION_SECRET;
});

describe("oauthState", () => {
  it("round-trips the user id", () => {
    const state = createOAuthState("11111111-2222-3333-4444-555555555555");
    expect(verifyOAuthState(state)).toBe("11111111-2222-3333-4444-555555555555");
  });

  it("does not contain the user id in the clear twice or fail on a normal uuid state", () => {
    const state = createOAuthState("11111111-2222-3333-4444-555555555555");
    // the id appears once (in the payload) and is signed
    expect(state.split("11111111-2222-3333-4444-555555555555")).toHaveLength(2);
  });

  it("rejects a tampered state", () => {
    const state = createOAuthState("user-a");
    // swap the user id but keep the expiry and signature
    const idx = state.indexOf(".");
    const last = state.lastIndexOf(".");
    const tampered = `user-b${state.slice(idx, last)}${state.slice(last)}`;
    expect(() => verifyOAuthState(tampered)).toThrow(/state check failed/);
  });

  it("rejects an expired state", () => {
    // a state whose expiry is in the past, signed with the same key
    const payload = "user-a.1";
    const sig = createHmac("sha256", Buffer.from(KEY, "base64")).update(payload).digest("base64url");
    expect(() => verifyOAuthState(`user-a.1.${sig}`)).toThrow(/expired/);
  });

  it("rejects a state made with a different key", () => {
    const state = createOAuthState("user-a");
    process.env.CONNECTION_SECRET = Buffer.from(new Uint8Array(32).fill(6)).toString("base64");
    expect(() => verifyOAuthState(state)).toThrow();
  });
});
