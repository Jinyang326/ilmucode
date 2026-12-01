import { describe, it, expect } from "vitest";
import { checkQuote, filterTermsByQuote } from "./quoteCheck";

const msg = "Can add one Douyin video? Thursday can? Fee still RM500 ok";

describe("checkQuote", () => {
  it("passes when the quote words appear in the message", () => {
    expect(checkQuote(msg, "add one Douyin video").ok).toBe(true);
  });

  it("passes despite case and punctuation differences", () => {
    expect(checkQuote(msg, "Fee still RM500 ok!").ok).toBe(true);
  });

  it("passes with >=80% word overlap for longer quotes", () => {
    // one wrong word out of five is tolerated
    expect(checkQuote(msg, "add one TikTok video Thursday can").ok).toBe(true);
  });

  it("drops a fabricated quote", () => {
    const r = checkQuote(msg, "usage rights worldwide granted");
    expect(r.ok).toBe(false);
    expect(r.reason).toBeDefined();
  });

  it("requires exact match for very short quotes", () => {
    expect(checkQuote(msg, "RM500").ok).toBe(true);
    expect(checkQuote(msg, "RM800").ok).toBe(false);
  });

  it("rejects an empty quote", () => {
    expect(checkQuote(msg, "").ok).toBe(false);
  });
});

describe("filterTermsByQuote", () => {
  it("keeps real terms and drops fabricated ones", () => {
    const { kept, dropped } = filterTermsByQuote(msg, [
      { quote: "add one Douyin video", description: "extra Douyin video" },
      { quote: "free lifetime usage rights", description: "fabricated" },
    ]);
    expect(kept).toHaveLength(1);
    expect(kept[0].quote).toBe("add one Douyin video");
    expect(dropped).toBe(1);
  });
});
