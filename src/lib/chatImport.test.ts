import { describe, it, expect } from "vitest";
import {
  parseWhatsApp,
  parseWeChatRecord,
  parsePlainText,
  coverageGaps,
  coverageGapList,
  coverageSummary,
  chatDate,
} from "./chatImport";

// All time assertions are on toISOString()/chatDate (UTC/zone-stable values),
// never on local getters, so the suite passes under any TZ.

const raw = `12/28/25, 9:14 PM - Sara Tan: ok can, one XHS video RM500
12/28/25, 9:15 PM - Brand Manager: great! can you also do a Douyin version?
12/28/25, 9:16 PM - Sara Tan: let me check my schedule 🤔
extra line of the same message`;

describe("parseWhatsApp — formats", () => {
  it("parses Android 12h export and identifies the creator", () => {
    const { messages, senders } = parseWhatsApp(raw, "Sara Tan");
    expect(messages).toHaveLength(3);
    expect(messages[0].sender).toBe("creator");
    expect(messages[1].sender).toBe("client");
    expect(messages[1].body).toBe("great! can you also do a Douyin version?");
    // 9:14 PM Malaysia wall-clock = 13:14 UTC
    expect(messages[0].sentAt.toISOString()).toBe("2025-12-28T13:14:00.000Z");
    expect(senders).toEqual(["Sara Tan", "Brand Manager"]);
  });

  it("keeps multi-line messages together", () => {
    const { messages } = parseWhatsApp(raw, "Sara Tan");
    expect(messages[2].body).toContain("extra line of the same message");
  });

  it("parses a 12h time with U+202F narrow no-break space before PM", () => {
    const chat = "17/11/2026, 5:50\u202fPM - 客户B: hello";
    const { messages } = parseWhatsApp(chat, "Me");
    expect(messages).toHaveLength(1);
    expect(messages[0].sentAt.toISOString()).toBe("2026-11-17T09:50:00.000Z");
    expect(messages[0].sender).toBe("client");
  });

  it("parses 24h time", () => {
    const chat = "17/11/2026, 17:04 - 客户B: hello";
    const { messages } = parseWhatsApp(chat, "Me");
    expect(messages).toHaveLength(1);
    expect(messages[0].sentAt.toISOString()).toBe("2026-11-17T09:04:00.000Z");
    expect(messages[0].body).toBe("hello");
  });

  it("parses lowercase pm without reading it as the sender", () => {
    const chat = "04/11/2026, 5:04 pm - 客户B: hello";
    const { messages, senders } = parseWhatsApp(chat, "Me");
    expect(messages).toHaveLength(1);
    expect(messages[0].sentAt.toISOString()).toBe("2026-11-04T09:04:00.000Z");
    expect(messages[0].body).toBe("hello");
    expect(senders).toEqual(["客户B"]);
  });

  it("parses a 2-digit year with the year hint", () => {
    const chat = "04/11/26, 9:14 am - 客户B: hello";
    const { messages } = parseWhatsApp(chat, "Me", 2026);
    expect(messages[0].sentAt.toISOString()).toBe("2026-11-04T01:14:00.000Z");
  });

  it("parses iPhone bracket format", () => {
    const chat = "[04/11/2026, 5:04:12 PM] 客户B: hello there";
    const { messages, senders } = parseWhatsApp(chat, "Me");
    expect(messages).toHaveLength(1);
    expect(messages[0].sender).toBe("client");
    expect(messages[0].body).toBe("hello there");
    expect(messages[0].sentAt.toISOString()).toBe("2026-11-04T09:04:12.000Z");
    expect(senders).toEqual(["客户B"]);
  });

  it("parses an iPhone media line with the invisible mark before the bracket", () => {
    const chat = "[04/11/2026, 5:04:12 PM] 客户B: first\n\u200E[04/11/2026, 5:04:12 PM] 客户B: \u200E<attached: 0001-PHOTO.jpg>";
    const { messages, systemLines } = parseWhatsApp(chat, "Me");
    expect(messages).toHaveLength(2);
    expect(messages[1].body).toBe("<attached: 0001-PHOTO.jpg>");
    expect(messages[1].sender).toBe("client");
    expect(systemLines).toHaveLength(0);
  });

  it("parses Chinese afternoon time, Android style", () => {
    const chat = "2026/11/4 下午5:04 - 客户B: hello";
    const { messages } = parseWhatsApp(chat, "Me");
    expect(messages[0].sentAt.toISOString()).toBe("2026-11-04T09:04:00.000Z");
    expect(messages[0].body).toBe("hello");
  });

  it("parses Chinese afternoon time with full-width colon, iPhone style", () => {
    const chat = "[2026/11/4 下午5:04:12] 客户B：hello";
    const { messages, senders } = parseWhatsApp(chat, "Me");
    expect(messages).toHaveLength(1);
    expect(messages[0].sentAt.toISOString()).toBe("2026-11-04T09:04:12.000Z");
    expect(messages[0].body).toBe("hello");
    expect(senders).toEqual(["客户B"]);
  });

  it("parses year-first dates as YYYY/MM/DD", () => {
    const chat = "2026/11/4 17:04 - 客户B: hello";
    const { messages } = parseWhatsApp(chat, "Me");
    expect(messages[0].sentAt.toISOString()).toBe("2026-11-04T09:04:00.000Z");
  });
});

describe("parseWhatsApp — system lines", () => {
  it("collects a join notice without a colon instead of gluing it to the previous message", () => {
    const chat = "[17/11/2026, 5:49 PM] 客户B: are you free?\n[17/11/2026, 5:50 PM] 客户B joined using this group's invite link";
    const { messages, systemLines } = parseWhatsApp(chat, "Me");
    expect(messages).toHaveLength(1);
    expect(messages[0].body).toBe("are you free?");
    expect(systemLines).toEqual(["[17/11/2026, 5:50 PM] 客户B joined using this group's invite link"]);
  });

  it("collects a group-name change even though the line has colons", () => {
    const chat = '[17/11/2026, 5:50 PM] 客户B changed the group name to "Campaign: Dec"';
    const { messages, systemLines, senders } = parseWhatsApp(chat, "Me");
    expect(messages).toHaveLength(0);
    expect(systemLines).toHaveLength(1);
    expect(senders).toEqual([]);
  });

  it("does not treat a sender name containing an English notice word as a system line", () => {
    const chat = "04/11/2026, 5:04 PM - Lefty Tan: hi";
    const { messages, systemLines, senders } = parseWhatsApp(chat, "Me");
    expect(messages).toHaveLength(1);
    expect(messages[0].body).toBe("hi");
    expect(senders).toEqual(["Lefty Tan"]);
    expect(systemLines).toHaveLength(0);
  });

  it("treats an 'added' notice as a system line even when it has a colon", () => {
    const chat = "04/11/2026, 5:04 PM - Addie added 客户C";
    const { messages, systemLines } = parseWhatsApp(chat, "Me");
    expect(messages).toHaveLength(0);
    expect(systemLines).toEqual(["04/11/2026, 5:04 PM - Addie added 客户C"]);
  });

  it("keeps a date mentioned mid-line inside the previous message", () => {
    const chat = [
      "04/11/2026, 5:04 PM - 客户B: Campaign brief",
      "Draft due 27/11/2026, 10:00 please",
      "Onsite 25/11/2026 11:00 - TBC: confirm later",
      "Thanks!",
      "04/11/2026, 5:30 PM - 我: ok",
    ].join("\n");
    const { messages, systemLines, senders } = parseWhatsApp(chat, "我");
    expect(messages).toHaveLength(2);
    expect(messages[0].sender).toBe("client");
    expect(messages[0].body).toContain("Campaign brief");
    expect(messages[0].body).toContain("Draft due 27/11/2026, 10:00 please");
    expect(messages[0].body).toContain("Onsite 25/11/2026 11:00 - TBC: confirm later");
    expect(messages[0].body).toContain("Thanks!");
    expect(messages[1].sender).toBe("creator");
    expect(messages[1].body).toBe("ok");
    expect(senders).toEqual(["客户B", "我"]);
    expect(systemLines).toHaveLength(0);
  });

  it("drops the iPhone encryption notice sent under a real sender name", () => {
    const chat = [
      "[04/12/2026, 10:02:33] Glow MY: \u200E\u200EMessages and calls are end-to-end encrypted. No one outside of this chat, not even WhatsApp, can read or listen to them.",
      "[04/12/2026, 10:03:41] Glow MY: Hi Mei! 1 reel RM500?",
      "[04/12/2026, 10:04:05] Mei: \u200Eimage omitted",
      "[04/12/2026, 10:05:12] Glow MY: ok can",
      "and a second line of the same message",
      "[04/12/2026, 10:06:00] Glow MY: This message was deleted",
    ].join("\n");
    const { messages, systemLines } = parseWhatsApp(chat, "Mei");
    expect(messages).toHaveLength(4);
    expect(messages.every((m) => !m.body.includes("end-to-end"))).toBe(true);
    // the 2-line message stays together
    expect(messages[2].body).toBe("ok can\nand a second line of the same message");
    expect(systemLines).toEqual([
      "[04/12/2026, 10:02:33] Glow MY: \u200E\u200EMessages and calls are end-to-end encrypted. No one outside of this chat, not even WhatsApp, can read or listen to them.",
    ]);
  });

  it("keeps date-like continuation lines inside the current message", () => {
    const chat = [
      "[04/12/2026, 9:00 AM] Glow MY: shoot date options:",
      "25/12/2026, 3:00 PM works?",
      "or 26/12/2026 morning",
      "[04/12/2026, 9:02 AM] Glow MY: pick one and i'll lock the studio",
    ].join("\n");
    const { messages, systemLines } = parseWhatsApp(chat, "Mei");
    expect(messages).toHaveLength(2);
    expect(messages[0].body).toContain("shoot date options:");
    expect(messages[0].body).toContain("25/12/2026, 3:00 PM works?");
    expect(messages[0].body).toContain("or 26/12/2026 morning");
    expect(systemLines).toHaveLength(0);
  });

  it("sends a date-prefixed notice to systemLines without gluing the next line to the earlier message", () => {
    const chat = [
      "[04/12/2026, 8:59 AM] Mei: here is the moodboard brief",
      "[05/12/2026, 9:00 AM] Glow MY added Sara",
      "[05/12/2026, 9:01 AM] Glow MY: thanks all",
    ].join("\n");
    const { messages, systemLines } = parseWhatsApp(chat, "Mei");
    expect(messages).toHaveLength(2);
    expect(messages[0].body).toBe("here is the moodboard brief");
    expect(messages[1].body).toBe("thanks all");
    expect(systemLines).toEqual(["[05/12/2026, 9:00 AM] Glow MY added Sara"]);
  });
});

describe("parseWhatsApp — synthetic agency chat", () => {
  const chat = [
    "[04/11/2026, 10:00 AM] 我: hi! share the details when you can",
    "[04/11/2026, 10:02 AM] 客户B: sure, here is the brief:",
    "1x Xiaohongshu Video",
    "keep the tone casual, RM450 total",
    "[04/11/2026, 10:05 AM] 客户C: we handle payment, fill this in:",
    "1. Full Name: Tan Mei Ling",
    "2. Address: 123 Jalan Utama 5",
    "3. Contact: 012-345 6789",
    "[04/11/2026, 10:08 AM] 客户B: done!",
  ].join("\n");

  it("counts messages, senders, creator and order", () => {
    const { messages, senders } = parseWhatsApp(chat, "我");
    expect(messages).toHaveLength(4);
    expect(senders).toEqual(["我", "客户B", "客户C"]);
    expect(messages[0].sender).toBe("creator");
    expect(messages[1].sender).toBe("client");
    expect(messages[3].sender).toBe("client");
    // multi-line brief stays one message
    expect(messages[1].body).toContain("1x Xiaohongshu Video");
    expect(messages[1].body).toContain("RM450 total");
    // numbered details form is a continuation of 客户C's message
    expect(messages[2].body).toContain("1. Full Name: Tan Mei Ling");
    // dates in order
    expect(messages[0].sentAt <= messages[1].sentAt).toBe(true);
    expect(messages[1].sentAt <= messages[2].sentAt).toBe(true);
    expect(messages[2].sentAt <= messages[3].sentAt).toBe(true);
  });
});

describe("parseWhatsApp — one date order and Malaysia times", () => {
  // the live-site chat: month-first lines and a 12/05 that must still be
  // 5 December, so the timeline stays in the order it was written
  const chat = [
    "10/20/26, 10:02 AM - Aina Lumi: Would you do 1 Instagram reel? Budget RM500.",
    "10/20/26, 10:15 AM - Mei: For 1 reel my rate is RM800.",
    "11/15/26, 3:25 PM - Aina Lumi: Payment within 14 days after posting.",
    "12/05/26, 9:10 AM - Aina Lumi: Can we also get the raw files?",
  ].join("\n");

  it("keeps the written order with Malaysia wall-clock times as UTC-8 instants", () => {
    const { messages } = parseWhatsApp(chat, "Mei");
    expect(messages).toHaveLength(4);
    expect(messages.map((m) => m.sentAt.toISOString())).toEqual([
      "2026-10-20T02:02:00.000Z",
      "2026-10-20T02:15:00.000Z",
      "2026-11-15T07:25:00.000Z",
      "2026-12-05T01:10:00.000Z",
    ]);
  });

  it("reports the coverage gaps of that chat exactly", () => {
    const { messages } = parseWhatsApp(chat, "Mei");
    expect(coverageGaps(coverageSummary(messages, "whatsapp").dates)).toEqual([
      "2026-10-20 → 2026-11-15 (26 days with no messages)",
      "2026-11-15 → 2026-12-05 (20 days with no messages)",
    ]);
  });

  it("gives the same holes as data, for the page to word in either language", () => {
    const { messages } = parseWhatsApp(chat, "Mei");
    expect(coverageGapList(coverageSummary(messages, "whatsapp").dates)).toEqual([
      { from: "2026-10-20", to: "2026-11-15", days: 26 },
      { from: "2026-11-15", to: "2026-12-05", days: 20 },
    ]);
  });

  it("reads a day-first chat in one order", () => {
    const dayFirst = "20/10/26, 10:02 AM - A: hi\n05/12/26, 9:10 AM - A: hi";
    const { messages } = parseWhatsApp(dayFirst, "Me");
    expect(messages[1].sentAt.toISOString()).toBe("2026-12-05T01:10:00.000Z");
  });

  it("reads an all-ambiguous chat as day-first (Malaysian exports)", () => {
    const ambiguous = "05/12/26, 9:10 AM - A: hi\n06/12/26, 9:10 AM - A: hi";
    const { messages } = parseWhatsApp(ambiguous, "Me");
    expect(messages.map((m) => m.sentAt.toISOString())).toEqual([
      "2026-12-05T01:10:00.000Z",
      "2026-12-06T01:10:00.000Z",
    ]);
  });

  it("keeps the per-line rule for a chat with evidence for both orders", () => {
    // 20/10 proves day-first, 10/21 is ambiguous under it — the second line
    // must not be month-swapped into an invalid October 21 → month 21
    const chat = "20/10/26, 10:02 AM - A: x\n10/21/26, 10:02 AM - A: y";
    const { messages } = parseWhatsApp(chat, "Me");
    expect(messages.map((m) => m.sentAt.toISOString())).toEqual([
      "2026-10-20T02:02:00.000Z",
      "2026-10-21T02:02:00.000Z",
    ]);
  });

  it("chatDate is the calendar date in Malaysia, not the UTC date", () => {
    const { messages } = parseWhatsApp("11/15/26, 11:30 PM - A: hi", "Me");
    expect(chatDate(messages[0].sentAt)).toBe("2026-11-15");
  });

  it("a WeChat record time is a Malaysia wall-clock time", () => {
    // a record needs two headers to be one
    const record = ["Brand Rep", "2026年06月05日 17:42", "hi", "Mei", "2026年06月05日 17:50", "ok"].join("\n");
    const { messages } = parseWeChatRecord(record, "Mei");
    expect(messages[0].sentAt.toISOString()).toBe("2026-06-05T09:42:00.000Z");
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

  it("treats a link line as the previous sender's, not sender 'https'", () => {
    const msgs = parsePlainText(
      "Me: hi, here is my rate card\nhttps://mei.my/ratecard\nClient: thanks! 1 reel RM500?",
      "Me"
    );
    expect(msgs).toHaveLength(3);
    expect(msgs[1].sender).toBe("creator");
    expect(msgs[1].body).toBe("https://mei.my/ratecard");
    expect(msgs[2].sender).toBe("client");
    expect(msgs[2].body).toBe("thanks! 1 reel RM500?");
  });
});

describe("parseWhatsApp — Chinese locale export", () => {
  const zhChat = `[2026/11/30 上午10:24:26] 品牌方: Dear, payment是RM250
[2026/11/30 上午10:24:45] Yoyooo: hihi 价格可以谈吗
[2026/11/30 下午12:38:18] Yoyooo: 那你去问一下可不可以400吧
[2026/11/30 下午2:08:14] 品牌方: 380能吗？`;

  it("parses [YYYY/M/D 上午H:MM] lines with sender names", () => {
    const { messages } = parseWhatsApp(zhChat, "Yoyooo");
    expect(messages).toHaveLength(4);
    expect(messages[0].sender).toBe("client");
    expect(messages[1].sender).toBe("creator");
  });

  it("converts 下午 to 24-hour (下午2:08 = 14:08)", () => {
    const { messages } = parseWhatsApp(zhChat, "Yoyooo");
    expect(messages[3].sentAt.toISOString()).toBe("2026-11-30T06:08:14.000Z");
  });

  it("keeps 下午12:38 as 12:38 (noon)", () => {
    const { messages } = parseWhatsApp(zhChat, "Yoyooo");
    expect(messages[2].sentAt.toISOString()).toBe("2026-11-30T04:38:18.000Z");
  });

  it("reads the message body after the sender colon", () => {
    const { messages } = parseWhatsApp(zhChat, "Yoyooo");
    expect(messages[1].body).toBe("hihi 价格可以谈吗");
  });

  it("collects senders from every Chinese-locale line in order of first appearance", () => {
    const { senders } = parseWhatsApp(zhChat, "Yoyooo");
    expect(senders).toEqual(["品牌方", "Yoyooo"]);
  });

  it("parses 年月日 separators without brackets, with a - separator", () => {
    const chat = "2026年11月30日 下午2:08 - 品牌方: 380能吗？";
    const { messages, senders } = parseWhatsApp(chat, "Yoyooo");
    expect(messages).toHaveLength(1);
    expect(messages[0].sender).toBe("client");
    expect(messages[0].sentAt.toISOString()).toBe("2026-11-30T06:08:00.000Z");
    expect(messages[0].body).toBe("380能吗？");
    expect(senders).toContain("品牌方");
  });

  it("treats 傍晚 like 下午 (傍晚6:05 = 18:05)", () => {
    const chat = "[2026/11/30 傍晚6:05:00] 品牌方: ok";
    const { messages } = parseWhatsApp(chat, "Yoyooo");
    expect(messages).toHaveLength(1);
    expect(messages[0].sentAt.toISOString()).toBe("2026-11-30T10:05:00.000Z");
  });
});
