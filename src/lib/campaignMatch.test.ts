import { describe, it, expect } from "vitest";
import { bestCampaignMatch, nameTokens } from "./campaignMatch";

const campaigns = [
  { id: "d1", client_name: "Glow Serum launch" },
  { id: "d2", client_name: "Kopi Kenangan CNY" },
  { id: "d3", client_name: "Official Shop MY" },
];

describe("bestCampaignMatch", () => {
  it("matches a person to the campaign sharing a distinctive word", () => {
    expect(bestCampaignMatch(["Glow Beauty Official", "glowbeauty.my"], campaigns)).toBe("d1");
    expect(bestCampaignMatch([null, "kopikenangan_my"], campaigns)).toBeNull(); // one word, no split
    expect(bestCampaignMatch(["Kopi Kenangan Malaysia"], campaigns)).toBe("d2");
  });

  it("generic words never match", () => {
    expect(bestCampaignMatch(["Random Official Shop"], campaigns)).toBeNull();
  });

  it("no names, no match", () => {
    expect(bestCampaignMatch([null, undefined, ""], campaigns)).toBeNull();
  });
});

describe("nameTokens", () => {
  it("splits handles and drops short or generic words", () => {
    expect(nameTokens("glow_beauty.my")).toEqual(["glow"]);
  });
});
