import { describe, it, expect } from "vitest";
import { prepareChat } from "./importPrep";

// a made-up two-sender chat in the English WhatsApp export format
const WHATSAPP_CHAT = [
  "[11/30/2026, 10:24:26 AM] Sara Tan: hi, can you do 1 XHS video?",
  "[11/30/2026, 10:26:02 AM] Sara Tan: my number is 012-345 6789",
  "[11/30/2026, 10:31:47 AM] Sara Tan: sure, RM800",
  "[11/30/2026, 10:32:15 AM] Sara Tan: ok deal",
  "[11/30/2026, 10:40:00 AM] Sara Tan: thanks Sara Tan!",
].join("\n");

// a no-date-lines paste: every non-empty line becomes one message
const PLAIN_CHAT = ["Sara: can you add one Douyin video?", "Me: yes, RM200 extra", "ok can lah"].join("\n");

describe("prepareChat", () => {
  it("masks the client's display name in message bodies of a WhatsApp chat", () => {
    const { messages, senders, usedWhatsAppParser } = prepareChat(WHATSAPP_CHAT, "Me");
    expect(usedWhatsAppParser).toBe(true);
    expect(senders).toEqual(["Sara Tan"]);
    expect(messages).toHaveLength(5);
    // the whole-word name mask covers the greeting; the phone number is masked too
    const last = messages[4].body;
    expect(last).toContain("thanks");
    expect(last).toContain("[NAME]");
    expect(last).not.toContain("Sara");
    expect(messages[1].body).toContain("[PHONE]");
    expect(messages[1].body).not.toContain("012-345 6789");
    // deal content survives the masking
    expect(messages[2].body).toContain("RM800");
  });

  it("uses the plain-text fallback when there are no date lines, with no name masking", () => {
    const { messages, senders, usedWhatsAppParser } = prepareChat(PLAIN_CHAT, "Me");
    expect(usedWhatsAppParser).toBe(false);
    expect(senders).toEqual([]);
    expect(messages).toHaveLength(3);
    // a line without a "Name:" label continues the previous sender's message
    expect(messages.map((m) => m.sender)).toEqual(["client", "creator", "creator"]);
    // the fallback has no senders to mask, so words stay as they are
    expect(messages[1].body).toBe("yes, RM200 extra");
    expect(messages[2].body).toBe("ok can lah");
  });
});
