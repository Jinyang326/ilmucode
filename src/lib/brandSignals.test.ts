import { describe, it, expect } from "vitest";
import { brandKeywords, brandScore } from "./brandSignals";

describe("brandKeywords", () => {
  it("finds brand and agency words, whole words only for latin", () => {
    expect(brandKeywords("Glow Beauty Official", "glowbeauty.my", "PR & collab: hello@glow.my")).toEqual([
      "official",
      "beauty",
      "pr",
      "collab",
    ]);
    expect(brandKeywords("What's the price?")).toEqual([]);
  });

  it("finds Chinese words anywhere and agency or headhunter accounts", () => {
    expect(brandKeywords("小红书商务合作")).toEqual(["合作", "商务"]);
    expect(brandKeywords("Star Talent Management", "starmgmt")).toEqual(["talent", "management"]);
  });
});

describe("brandScore", () => {
  it("a verified business account with many followers is a likely brand, with reasons", () => {
    const r = brandScore({ peer_verified: true, peer_professional: true, peer_followers: 12_400, peer_keywords: [] });
    expect(r.likely).toBe(true);
    expect(r.reasons).toEqual(["Business or creator account", "Verified", "12k followers"]);
  });

  it("a personal account from an agent still counts through its words", () => {
    const r = brandScore({ peer_professional: false, peer_followers: 300, peer_keywords: ["agency", "talent"] });
    expect(r.likely).toBe(true);
    expect(r.reasons).toEqual(["Profile says “agency”, “talent”"]);
  });

  it("the first-message check outweighs a plain profile, and a no lowers the score", () => {
    expect(brandScore({ prescreen_work: true, prescreen_reason: "asks about a paid collab" })).toEqual({
      score: 3,
      likely: true,
      reasons: ["First message: asks about a paid collab"],
    });
    expect(brandScore({ prescreen_work: false, peer_professional: true }).likely).toBe(false);
  });

  it("no signals: not likely, no reasons (it stays in Other chats, never called personal)", () => {
    expect(brandScore({})).toEqual({ score: 0, likely: false, reasons: [] });
  });
});
