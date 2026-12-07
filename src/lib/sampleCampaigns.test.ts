import { describe, expect, it } from "vitest";
import { prepareChat } from "./importPrep";
import { SAMPLE_CAMPAIGNS, SAMPLE_CREATOR, samplesToAdd } from "./sampleCampaigns";

describe("sample campaigns", () => {
  it("every sample is labelled as a sample", () => {
    for (const s of SAMPLE_CAMPAIGNS) expect(s.name.endsWith("(sample)")).toBe(true);
  });

  it("every sample chat parses with messages from both sides", () => {
    for (const s of SAMPLE_CAMPAIGNS) {
      const { messages } = prepareChat(s.chat, SAMPLE_CREATOR);
      expect(messages.length, s.name).toBeGreaterThanOrEqual(4);
      expect(messages.some((m) => m.sender === "creator"), s.name).toBe(true);
      expect(messages.some((m) => m.sender === "client"), s.name).toBe(true);
    }
  });

  it("adds only the samples the account does not have yet", () => {
    expect(samplesToAdd([]).map((s) => s.name)).toEqual(SAMPLE_CAMPAIGNS.map((s) => s.name));
    expect(samplesToAdd(["  kopi kaw  raya (Sample) ", "My own deal"]).map((s) => s.name)).toEqual([
      "Lumi Glow (sample)",
      "Teh Tarik Co (sample)",
    ]);
    expect(samplesToAdd(SAMPLE_CAMPAIGNS.map((s) => s.name))).toEqual([]);
  });
});
