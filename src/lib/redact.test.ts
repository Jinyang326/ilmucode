import { describe, it, expect } from "vitest";
import { redact, redactNames } from "./redact";

describe("redact — form-field labels", () => {
  it("masks the value after a form-field label at the start of the line", () => {
    const { text } = redact("1. Full Name (As per IC): Tan Mei Ling");
    expect(text).toBe("1. Full Name (As per IC): [NAME]");
  });

  it("masks the value after a label with a full-width colon", () => {
    const { text } = redact("姓名：张三");
    expect(text).toBe("姓名：[NAME]");
  });

  it("masks the value with bullet and dash numbering", () => {
    const { text } = redact("- Shipping Address: 123 Jalan Utama 5, 43000 Kajang\n• Contact no: 012-345 6789");
    expect(text).toContain("- Shipping Address: [ADDRESS]");
    expect(text).toContain("• Contact no: [PHONE]");
  });

  it("keeps a line whose label is mid-sentence, not at the start", () => {
    const { text, maskedCount } = redact("Brand name: Glow");
    expect(text).toBe("Brand name: Glow");
    expect(maskedCount).toBe(0);
  });

  it("leaves empty values and existing placeholders alone", () => {
    const { text, maskedCount } = redact("4. Bank no:\n5. Address: [地址]");
    expect(text).toBe("4. Bank no:\n5. Address: [地址]");
    expect(maskedCount).toBe(0);
  });

  it("masks a value that sits on the next line after the label", () => {
    const { text } = redact("Shipping Address:\nNo 12, Jalan Contoh 1, 47300 Petaling Jaya");
    expect(text).toBe("Shipping Address:\n[ADDRESS]");
  });

  it("keeps a blank request form exactly as it was", () => {
    const form = [
      "1. Full Name (As per IC):",
      "2. Shipping Address:",
      "3. Bank acc:",
      "4. Bank no:",
      "5. Contact num:",
      "6. IC number ( As per bank acc holder):",
    ].join("\n");
    const { text, maskedCount } = redact(form);
    expect(text).toBe(form);
    expect(maskedCount).toBe(0);
  });
});

describe("redact — values", () => {
  it("masks IC numbers with spaces or dashes", () => {
    const { text } = redact("IC with spaces 990101 14 5678 and dashes 980723-14-5623");
    expect(text).toBe("IC with spaces [IC] and dashes [IC]");
  });

  it("masks emails as before", () => {
    const { text } = redact("email me at sara.tan@gmail.com please");
    expect(text).toBe("email me at [EMAIL] please");
  });

  it("masks WhatsApp group invite links and wa.me / t.me links, keeps other links", () => {
    const { text } = redact(
      "join https://chat.whatsapp.com/AbCdEf123456 or https://wa.me/601234567890 or t.me/ducks daily, map https://maps.google.com/?q=cafe stays"
    );
    expect(text).toContain("[LINK]");
    expect(text).not.toContain("chat.whatsapp.com");
    expect(text).not.toContain("wa.me");
    expect(text).not.toContain("t.me/ducks");
    expect(text).toContain("https://maps.google.com/?q=cafe");
  });

  it("masks mobiles and Malaysian landlines", () => {
    const { text } = redact("call 011-1234 5678 or the office 03-7956 1234 or 04-123 4567 or +60 3-7956 1234");
    expect(text).not.toContain("011-1234");
    expect(text).not.toContain("03-7956");
    expect(text).not.toContain("04-123");
    expect((text.match(/\[PHONE\]/g) ?? []).length).toBe(4);
  });

  it("masks phone numbers from outside Malaysia", () => {
    const { text } = redact("sms +65 9123 4567 or call +62 812-3456-7890 or +86 138 0013 8000");
    expect(text).not.toContain("9123");
    expect(text).not.toContain("3456-7890");
    expect((text.match(/\[PHONE\]/g) ?? []).length).toBe(3);
  });

  it("keeps prices and dates when masking foreign phones", () => {
    const { text, maskedCount } = redact("total RM1,200, deposit +RM150, +150 for one more story, shoot 25/12/2026");
    expect(text).toBe("total RM1,200, deposit +RM150, +150 for one more story, shoot 25/12/2026");
    expect(maskedCount).toBe(0);
  });

  it("masks bank account numbers with spaces or dashes, and solid runs", () => {
    const { text } = redact("transfer to 5123 4567 8901 or 162-123-456789 or 1234567890123 ok");
    expect(text).not.toContain("5123 4567 8901");
    expect(text).not.toContain("162-123-456789");
    expect(text).not.toContain("1234567890123");
    expect((text.match(/\[BANK\]/g) ?? []).length).toBe(3);
  });

  it("does not mask numbers right after an RM price", () => {
    const { text, maskedCount } = redact("total RM450 then RM 1234 5678 9012 and rm 162-123-456789 ok");
    expect(maskedCount).toBe(0);
    expect(text).toContain("RM 1234 5678 9012");
    expect(text).toContain("rm 162-123-456789");
  });

  it("does not mask dates with a time", () => {
    const { text, maskedCount } = redact("Onsite: 25-11-2026 10am\nDate 2026-11-25 10:00\n25 11 2026 1100");
    expect(text).toBe("Onsite: 25-11-2026 10am\nDate 2026-11-25 10:00\n25 11 2026 1100");
    expect(maskedCount).toBe(0);
  });

  it("still masks grouped account numbers after the date check", () => {
    const { text } = redact("transfer to 5123 4567 8901 or 162-123-456789 or 7012 3456 78 ok");
    expect((text.match(/\[BANK\]/g) ?? []).length).toBe(3);
    expect(text).not.toContain("5123 4567 8901");
    expect(text).not.toContain("162-123-456789");
    expect(text).not.toContain("7012 3456 78");
  });

  it("does not mask dates, times and quantities", () => {
    const { text, maskedCount } = redact("due 25 Nov 2026 or 27/11/2026 at 10:00 or 11am, 2 days, 1x Xiaohongshu Video");
    expect(text).toBe("due 25 Nov 2026 or 27/11/2026 at 10:00 or 11am, 2 days, 1x Xiaohongshu Video");
    expect(maskedCount).toBe(0);
  });

  it("keeps campaign and other mid-line labels the ledger needs", () => {
    const { text } = redact("Brand name: Glow\nCampaign: University Experience Series\nRM 1,200 confirmed, RM380 deposit");
    expect(text).toBe("Brand name: Glow\nCampaign: University Experience Series\nRM 1,200 confirmed, RM380 deposit");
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

describe("redact — full agency details block", () => {
  it("masks every value and keeps every label", () => {
    const block = [
      "1. Full Name: Tan Mei Ling",
      "2. Shipping Address: 123 Jalan Utama 5, 43000 Kajang",
      "3. Bank acc: Maybank",
      "4. Bank no: 5123 4567 8901",
      "5. Contact num: 012-345 6789",
      "6. IC number: 990101 14 5678",
    ].join("\n");
    const { text } = redact(block);
    expect(text).toBe(
      [
        "1. Full Name: [NAME]",
        "2. Shipping Address: [ADDRESS]",
        "3. Bank acc: [BANK]",
        "4. Bank no: [BANK]",
        "5. Contact num: [PHONE]",
        "6. IC number: [IC]",
      ].join("\n")
    );
  });
});

describe("redactNames", () => {
  it("replaces only real names, skipping generic words", () => {
    const { text, maskedCount } = redactNames("Hi, I'm 客户B 我们 Me", ["客户B", "我", "Me"]);
    expect(text).toBe("Hi, I'm [NAME] 我们 Me");
    expect(maskedCount).toBe(1);
  });

  it("replaces every occurrence, longest name first", () => {
    const { text, maskedCount } = redactNames("Tan Mei Ling said Tan Mei Ling pays for Tan", ["Tan", "Tan Mei Ling"]);
    expect(text).toBe("[NAME] said [NAME] pays for [NAME]");
    expect(maskedCount).toBe(3);
  });

  it("skips names shorter than 2 characters", () => {
    const { text, maskedCount } = redactNames("call B back", ["B"]);
    expect(text).toBe("call B back");
    expect(maskedCount).toBe(0);
  });

  it("masks Latin names only as whole words", () => {
    const { text } = redactNames("Tanjung Malim, Announcement from Ann, Tan here", ["Ann", "Tan"]);
    expect(text).toBe("Tanjung Malim, Announcement from [NAME], [NAME] here");
  });

  it("masks Chinese names inside a longer sentence", () => {
    const { text } = redactNames("客户B说好", ["客户B"]);
    expect(text).toBe("[NAME]说好");
  });

  it("masks the first word of a multi-word Latin name, not the surname alone", () => {
    const { text } = redactNames("Sara here, Tan will join, meet at Tanjung Bidara, Mei ok?", ["Sara Tan", "Mei"]);
    expect(text).toBe("[NAME] here, Tan will join, meet at Tanjung Bidara, [NAME] ok?");
  });

  it("masks a brand's first word as a whole word, case-sensitively", () => {
    const { text } = redactNames("Glow glow Glowing", ["Glow Skincare MY"]);
    expect(text).toBe("[NAME] glow Glowing");
  });
});
