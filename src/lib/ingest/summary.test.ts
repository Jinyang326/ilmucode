import { describe, it, expect } from "vitest";
import { mergeTermTopics } from "./summary";

const none = { fee: false, deliverables: false, deadline: false, usage_rights: false, payment: false, revisions: false };

describe("mergeTermTopics", () => {
  it("a ledger term of any status marks its topic as mentioned", () => {
    expect(mergeTermTopics(none, ["usage_rights", "payment_date", "other"])).toEqual({
      ...none,
      usage_rights: true,
      payment: true,
    });
  });

  it("keeps what the model already found", () => {
    expect(mergeTermTopics({ ...none, fee: true }, [])).toEqual({ ...none, fee: true });
  });
});
