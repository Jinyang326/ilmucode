import { describe, expect, it } from "vitest";
import { parseChatLikeImport, parseWeChatRecord } from "./chatImport";

// the shape the ClawBot gives a forwarded chat record: her forward header
// (name + forward time), then the original sender and time, then the text
const RECORD = [
  "Mei",
  "2026年12月05日 21:52",
  "Brand Rep",
  "2026年06月05日 17:42",
  "项目：拼多多",
  "实际合作价 ：400 元",
  "",
  "1、合作步骤：视频",
  "Mei",
  "2026年12月05日 21:52",
  "Brand Rep",
  "2026年06月05日 17:42",
  "[文件] brief.pdf",
  "Mei",
  "2026年12月05日 21:52",
  "[文件] brief.pdf",
  "Mei",
  "2026年12月05日 21:52",
  "Mei",
  "2026年06月11日 17:09",
  "好的",
  "Mei",
  "2026年12月05日 21:52",
  "Mei",
  "2026年06月11日 17:09",
  "确认",
  "Mei",
  "2026年12月05日 21:52",
  "Brand Rep",
  "2026年06月11日 18:28",
  "@Mei 蒲公英接单改价【400】元",
].join("\n");

describe("parseWeChatRecord", () => {
  it("one message per sender header, whatever lines it has", () => {
    const { messages, senders } = parseWeChatRecord(RECORD, "Me");
    expect(messages.map((m) => m.body)).toEqual([
      "项目：拼多多\n实际合作价 ：400 元\n\n1、合作步骤：视频",
      "[文件] brief.pdf",
      "好的",
      "确认",
      "@Mei 蒲公英接单改价【400】元",
    ]);
    expect(senders).toEqual(["Brand Rep", "Mei"]);
  });

  it("the forwarder is her: her messages are creator, the rep's are client", () => {
    const { messages } = parseWeChatRecord(RECORD, "Me");
    expect(messages.map((m) => m.sender)).toEqual(["client", "client", "creator", "creator", "client"]);
  });

  it("keeps the original times, not the forward time", () => {
    const { messages } = parseWeChatRecord(RECORD, "Me");
    // WeChat record times are Malaysia wall-clock times: 17:42 MYT = 09:42 UTC
    expect(messages[0].sentAt.toISOString()).toBe("2026-06-05T09:42:00.000Z");
    expect(messages[4].sentAt.toISOString()).toBe("2026-06-11T10:28:00.000Z");
  });

  it("a record without the forward layer: the name given marks her", () => {
    const raw = ["Brand Rep", "06月05日 17:42", "hi", "Mei", "06月05日 17:50", "ok"].join("\n");
    const { messages } = parseWeChatRecord(raw, "Mei", 2026);
    expect(messages.map((m) => [m.sender, m.body])).toEqual([
      ["client", "hi"],
      ["creator", "ok"],
    ]);
  });

  it("plain text is not a record", () => {
    expect(parseWeChatRecord("price 500\nok can", "Me").messages).toEqual([]);
  });

  it("parseChatLikeImport reads the record (WeChat notes go through it)", () => {
    const r = parseChatLikeImport(RECORD, "Me");
    expect(r.messages).toHaveLength(5);
    expect(r.senders).toContain("Brand Rep");
  });
});
