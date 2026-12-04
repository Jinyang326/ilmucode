import { describe, it, expect } from "vitest";
import { groupSources } from "./messageSources";

describe("groupSources", () => {
  it("groups messages by where they came from, oldest item first", () => {
    const r = groupSources([
      { source: "screenshots", source_ref: "up-1", sent_at: "2026-12-03T10:00:00Z" },
      { source: null, source_ref: null, sent_at: "2026-12-01T09:00:00Z" },
      { source: "chat", source_ref: "conv-1", sent_at: "2026-12-02T09:00:00Z" },
      { source: "screenshots", source_ref: "up-1", sent_at: "2026-12-03T10:01:00Z" },
      { source: "chat", source_ref: "conv-1", sent_at: "2026-12-02T08:00:00Z" },
    ]);
    expect(r).toEqual([
      { kind: "earlier", ref: null, count: 1, first: "2026-12-01T09:00:00Z", last: "2026-12-01T09:00:00Z" },
      { kind: "chat", ref: "conv-1", count: 2, first: "2026-12-02T08:00:00Z", last: "2026-12-02T09:00:00Z" },
      { kind: "screenshots", ref: "up-1", count: 2, first: "2026-12-03T10:00:00Z", last: "2026-12-03T10:01:00Z" },
    ]);
  });

  it("messages with no source column at all are earlier messages", () => {
    expect(groupSources([{ sent_at: "2026-12-01T00:00:00Z" }])[0].kind).toBe("earlier");
  });
});
