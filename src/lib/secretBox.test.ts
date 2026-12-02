import { describe, it, expect, afterEach } from "vitest";
import { seal, open } from "./secretBox";

// a made-up 32-byte base64 key, as tests must never use real values
const KEY = Buffer.from(new Uint8Array(32).fill(7)).toString("base64");

afterEach(() => {
  delete process.env.CONNECTION_SECRET;
});

describe("secretBox", () => {
  it("round-trips a token", () => {
    process.env.CONNECTION_SECRET = KEY;
    const sealed = seal("a-made-up-token");
    expect(sealed).not.toContain("a-made-up-token");
    expect(open(sealed)).toBe("a-made-up-token");
  });

  it("seals the same text differently each time (random IV)", () => {
    process.env.CONNECTION_SECRET = KEY;
    expect(seal("same")).not.toBe(seal("same"));
  });

  it("fails with a wrong key", () => {
    process.env.CONNECTION_SECRET = KEY;
    const sealed = seal("a-made-up-token");
    process.env.CONNECTION_SECRET = Buffer.from(new Uint8Array(32).fill(9)).toString("base64");
    expect(() => open(sealed)).toThrow();
  });

  it("fails on tampered text", () => {
    process.env.CONNECTION_SECRET = KEY;
    const sealed = seal("a-made-up-token");
    const parts = sealed.split(".");
    // flip bytes in the ciphertext
    parts[3] = Buffer.from(
      Buffer.from(parts[3], "base64").map((b) => (b === 1 ? 2 : 1))
    ).toString("base64");
    expect(() => open(parts.join("."))).toThrow();
    // flip a byte in the auth tag
    const tag = Buffer.from(sealed.split(".")[2], "base64");
    tag[0] = tag[0] ^ 0xff;
    expect(() => open([sealed.split(".")[0], sealed.split(".")[1], tag.toString("base64"), sealed.split(".")[3]].join("."))).toThrow();
  });

  it("throws when CONNECTION_SECRET is missing or the wrong size", () => {
    expect(() => seal("x")).toThrow(/CONNECTION_SECRET/);
    process.env.CONNECTION_SECRET = "dG9vc2hrtza"; // not 32 bytes once decoded
    expect(() => seal("x")).toThrow(/32 bytes/);
  });
});
