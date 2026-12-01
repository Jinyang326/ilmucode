import { describe, it, expect } from "vitest";
import { parseWhatsApp, parsePlainText, coverageGaps } from "./chatImport";

const raw = `12/28/25, 9:14 PM - Sara Tan: ok can, one XHS video RM500
12/28/25, 9:15 PM - Brand Manager: great! can you also do a Douyin version?
12/28/25, 9:16 PM - Sara Tan: let me check my schedule 🤔
extra line of the same message`;

describe("parseWhatsApp", () => {
  it("splits messages and identifies the creator", () => {
    const { messages } = parseWhatsApp(raw, "Sara Tan");
    expect(messages).toHaveLength(3);
    expect(messages[0].sender).toBe("creator");
    expect(messages[1].sender).toBe("client");
    expect(messages[1].body).toBe("great! can you also do a Douyin version?");
  });

  it("keeps multi-line messages together", () => {
    const { messages } = parseWhatsApp(raw, "Sara Tan");
    expect(messages[2].body).toContain("extra line of the same message");
  });

  it("parses the timestamp", () => {
    const { messages } = parseWhatsApp(raw, "Sara Tan");
    expect(messages[0].sentAt.getFullYear()).toBe(2025);
    expect(messages[0].sentAt.getHours()).toBe(21);
  });
});

describe("coverageGaps", () => {
  it("flags holes longer than 14 days", () => {
    const gaps = coverageGaps(["2026-11-20", "2026-12-10"]);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toContain("20 days");
  });

  it("passes a dense timeline", () => {
    expect(coverageGaps(["2026-11-20", "2026-11-25", "2026-11-30"])).toHaveLength(0);
  });
});

describe("parsePlainText", () => {
  it("splits plain lines without date headers into messages", () => {
    const msgs = parsePlainText("Brand: hi we want a video\nMe: ok can\nBrand: also raw files?", "Me");
    expect(msgs).toHaveLength(3);
    expect(msgs[0].sender).toBe("client");
    expect(msgs[1].sender).toBe("creator");
    expect(msgs[2].body).toBe("also raw files?");
  });

  it("continues the previous sender for bare lines", () => {
    const msgs = parsePlainText("Brand: first line\nsecond line same person", "Me");
    expect(msgs[1].sender).toBe("client");
    expect(msgs[1].body).toBe("second line same person");
  });

  it("keeps timestamps in order", () => {
    const msgs = parsePlainText("a: 1\nb: 2\nc: 3", "Me");
    expect(msgs[0].sentAt <= msgs[1].sentAt).toBe(true);
    expect(msgs[1].sentAt <= msgs[2].sentAt).toBe(true);
  });
});
