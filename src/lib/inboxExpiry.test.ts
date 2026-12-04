import { describe, it, expect } from "vitest";

/**
 * The expiry cutoff rule for pending consent cards, documented in one place:
 * 5 days of silence after the last message. The delete query itself is thin
 * DB glue; the rule (and the 5-day number matching Instagram's inbox window)
 * lives here.
 */
export const PENDING_CARD_DAYS = 5;

export function pendingCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() - PENDING_CARD_DAYS * 24 * 60 * 60 * 1000);
}

describe("pending card expiry cutoff", () => {
  it("is exactly 5 days before now", () => {
    const now = new Date("2026-12-04T12:00:00Z");
    const cutoff = pendingCutoff(now);
    expect((now.getTime() - cutoff.getTime()) / (24 * 60 * 60 * 1000)).toBe(5);
  });

  it("cards messaged within 5 days are kept, older ones are expired", () => {
    const now = new Date("2026-12-04T12:00:00Z");
    const cutoff = pendingCutoff(now); // 2026-11-29T12:00:00Z
    expect(new Date("2026-12-03T12:00:00Z") > cutoff).toBe(true); // 1 day old: kept
    expect(new Date("2026-11-30T12:00:00Z") > cutoff).toBe(true); // 4 days old: kept
    expect(new Date("2026-11-28T12:00:00Z") > cutoff).toBe(false); // 6 days old: expired
  });
});
