import { describe, it, expect } from "vitest";
import { redact } from "./redact";

describe("redact", () => {
  it("masks Malaysian phone numbers", () => {
    const { text, maskedCount } = redact("Call me at 011-1234 5678 or +60 3-1234 5678");
    expect(text).not.toContain("011-1234");
    expect(text).toContain("[PHONE]");
    expect(maskedCount).toBeGreaterThanOrEqual(2);
  });

  it("masks emails", () => {
    const { text } = redact("email me at sara.tan@gmail.com please");
    expect(text).toBe("email me at [EMAIL] please");
  });

  it("masks IC numbers", () => {
    const { text } = redact("my IC is 980723-14-5623");
    expect(text).toContain("[IC]");
    expect(text).not.toContain("980723");
  });

  it("masks bank account numbers", () => {
    const { text } = redact("transfer to 1234567890123 ok");
    expect(text).toContain("[BANK]");
    expect(text).not.toContain("1234567890123");
  });

  it("leaves ordinary chat untouched", () => {
    const chat = "ok can lah, one more XHS video, Thursday can?";
    expect(redact(chat).text).toBe(chat);
    expect(redact(chat).maskedCount).toBe(0);
  });

  it("applies IC before bank so an IC is not double-masked as bank", () => {
    const { text } = redact("IC 980723-14-5623 and acc 1234567890");
    expect(text).toContain("[IC]");
    expect(text).toContain("[BANK]");
  });
});
