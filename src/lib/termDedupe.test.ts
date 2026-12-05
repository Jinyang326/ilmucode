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

  it("two fee rows with different non-null amounts are different offers: both stay, each with its own quote", () => {
    // measured: the old merge kept the max amount with the other row's quote
    const merged = dedupeTerms([
      t({ kind: "fee", description: "Client counter-offer RM300", status: "proposed", amount: 300, quote: "counter 300" }),
      t({ kind: "fee", description: "Client counter-offer RM380", status: "proposed", amount: 380, quote: "counter 380" }),
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0].amount).toBe(300);
    expect(merged[0].quote).toBe("counter 300");
    expect(merged[1].amount).toBe(380);
    expect(merged[1].quote).toBe("counter 380");
  });

  it("fee rows with the same amount or one without an amount still merge", () => {
    const merged = dedupeTerms([
      t({ kind: "fee", description: "Client counter-offer RM300", status: "proposed", amount: 300, quote: "counter 300" }),
      t({ kind: "fee", description: "Client counter-offer is RM300", status: "agreed", amount: 300, quote: "agreed 300" }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].status).toBe("agreed");
    const fill = dedupeTerms([
      t({ kind: "fee", description: "Client counter-offer RM300", status: "proposed", amount: null, quote: "counter" }),
      t({ kind: "fee", description: "Client counter-offer RM300 extra", status: "proposed", amount: 300, quote: "counter 300" }),
    ]);
    expect(fill).toHaveLength(1);
    expect(fill[0].amount).toBe(300);
  });

  it("an add-on RM150 and a base RM150 do not merge", () => {
    // the add-on is priced on top of the main fee, not a copy of it
    const merged = dedupeTerms([
      t({ kind: "fee", description: "extra story", status: "agreed", amount: 150, addon: true }),
      t({ kind: "fee", description: "extra story", status: "proposed", amount: 150 }),
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0].addon).toBe(true);
    expect(merged[1].addon).toBeUndefined();
  });

  it("two rows of the SAME add-on thing merge into one", () => {
    const merged = dedupeTerms([
      t({ kind: "fee", description: "extra story", status: "proposed", amount: 150, addon: true }),
      t({ kind: "fee", description: "extra story", status: "agreed", amount: 150, addon: true }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].status).toBe("agreed");
  });

  it("a moved date is never merged into the old one: 12 Dec and 15 Dec both stay", () => {
    // measured (case11 run 2): the agreed "push posting to 15 Dec" was merged
    // into the proposed "post by 12 Dec" row, so the ledger showed 12 Dec agreed
    const merged = dedupeTerms([
      t({
        kind: "deadline",
        description: "Post by 12 Dec",
        status: "proposed",
        quote: "post by 12 Dec ya",
        sourceMessageIndex: 0,
      }),
      t({
        kind: "deadline",
        description: "Push posting to 15 Dec",
        status: "agreed",
        quote: "can push posting to 15 Dec instead?",
        sourceMessageIndex: 2,
        decidedInMessageIndex: 3,
      }),
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0].status).toBe("proposed");
    expect(merged[0].description).toBe("Post by 12 Dec");
    expect(merged[1].status).toBe("agreed");
    expect(merged[1].description).toBe("Push posting to 15 Dec");
    expect(merged[1].decidedInMessageIndex).toBe(3);
  });

  it("two onsite dates with the same time are different offers: 25 Nov 11am and 27 Nov 11am both stay", () => {
    // sharing the hour must not let the days merge: each row names a day the
    // other does not
    const merged = dedupeTerms([
      t({ kind: "deadline", description: "Onsite 25 Nov 11am", status: "proposed", quote: "onsite 25 Nov 11am (TBC)" }),
      t({ kind: "deadline", description: "Onsite 27 Nov 11am", status: "agreed", quote: "onsite on 27 Nov 11am", decidedInMessageIndex: 3 }),
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0].status).toBe("proposed");
    expect(merged[1].status).toBe("agreed");
  });

  it("a date with an extra time on one side only still merges: 15 Dec with '15 Dec 3pm'", () => {
    // only one side names an extra number (the 3), so there is no conflict
    const merged = dedupeTerms([
      t({ kind: "deadline", description: "Post by 15 Dec", status: "proposed", quote: "post by 15 Dec ya" }),
      t({ kind: "deadline", description: "post on 15 Dec 3pm", status: "agreed", quote: "post on 15 Dec 3pm ok?", decidedInMessageIndex: 2 }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].status).toBe("agreed");
  });

  it("dates that share their number still merge: 15 Dec with 'post on 15 Dec'", () => {
    const merged = dedupeTerms([
      t({ kind: "deadline", description: "Post by 15 Dec", status: "proposed", quote: "post by 15 Dec ya" }),
      t({
        kind: "deadline",
        description: "post on 15 Dec",
        status: "agreed",
        quote: "posting on 15 Dec ok?",
        decidedInMessageIndex: 3,
      }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].status).toBe("agreed");
  });

  it("a merge without a date conflict replaces the description with the agreed row's", () => {
    const merged = dedupeTerms([
      t({ kind: "deadline", description: "Post by 15 Dec", status: "proposed", quote: "post by 15 Dec" }),
      t({
        kind: "deadline",
        description: "post on 15 Dec",
        status: "agreed",
        quote: "post on 15 Dec",
        sourceMessageIndex: 1,
        decidedInMessageIndex: 2,
      }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].status).toBe("agreed");
    // the row now carries the agreed row's words and evidence together
    expect(merged[0].description).toBe("post on 15 Dec");
    expect(merged[0].sourceMessageIndex).toBe(1);
    expect(merged[0].decidedInMessageIndex).toBe(2);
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
