import { describe, it, expect } from "vitest";
import { sameThing, dedupeTerms, type MergeableTerm } from "./termDedupe";

const t = (over: Partial<MergeableTerm>): MergeableTerm => ({
  kind: "deliverable",
  description: "",
  status: "proposed",
  amount: null,
  quote: "q",
  sourceMessageIndex: 0,
  ...over,
});

describe("sameThing", () => {
  it("matches the raw-files variants from the real chat", () => {
    expect(sameThing("Raw files", "Raw files to be provided too")).toBe(true);
    expect(sameThing("RM200 extra for raw files", "Raw files, extra RM200")).toBe(true);
    expect(sameThing("RM200 extra for raw files", "Raw files")).toBe(true);
  });

  it("does not match unrelated terms", () => {
    expect(sameThing("RM500 budget", "Post by 12 Dec")).toBe(false);
    expect(sameThing("2 rounds of revision included", "Raw files")).toBe(false);
  });

  it("keeps the fee separate from the deliverable of the same deal", () => {
    // measured case: "1 reel" vs "RM400 for 1 reel" — same words but the fee
    // row and the deliverable row answer different questions. They only stay
    // separate through the kind guard in dedupeTerms, not sameThing alone.
    const merged = dedupeTerms([
      t({ kind: "deliverable", description: "1 reel", status: "proposed" }),
      t({ kind: "fee", description: "RM400 for 1 reel", status: "agreed", amount: 400 }),
    ]);
    expect(merged).toHaveLength(2);
  });
});

describe("dedupeTerms", () => {
  it("collapses the four raw-files rows into one agreed row with the amount", () => {
    const merged = dedupeTerms([
      t({ description: "Raw files", status: "proposed" }),
      t({ description: "RM200 extra for raw files", status: "agreed", amount: 200, decidedInMessageIndex: 6 }),
      t({ description: "Raw files to be provided too", status: "proposed" }),
      t({ description: "Raw files, extra RM200", status: "proposed", amount: 200 }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].status).toBe("agreed");
    expect(merged[0].amount).toBe(200);
    expect(merged[0].decidedInMessageIndex).toBe(6);
  });

  it("keeps unrelated terms untouched and in order", () => {
    const merged = dedupeTerms([
      t({ description: "1 XHS video for skincare launch", status: "agreed" }),
      t({ description: "RM500 budget", status: "agreed", amount: 500 }),
      t({ description: "Post by 12 Dec", status: "agreed" }),
    ]);
    expect(merged).toHaveLength(3);
  });

  it("does not mutate the input array", () => {
    const input = [t({ description: "Raw files", status: "proposed" })];
    dedupeTerms([...input, t({ description: "Raw files too", status: "agreed" })]);
    expect(input[0].status).toBe("proposed");
  });
});
