import { describe, it, expect } from "vitest";
import { needsReconnect, connectionCardState, connectedCount, identityLine, type ConnectionLike } from "./connectionStatus";

/** Made-up rows: a provider with an error row and a fresh active one is the
 *  5 Dec case — connection A went "error" (session expired), a re-scan made
 *  connection B active. */
type Row = ConnectionLike & { id: string };

describe("needsReconnect", () => {
  it("shows the banner when a provider has only an error connection", () => {
    const rows: Row[] = [
      { id: "c1", provider: "wechat", status: "error" },
      { id: "c2", provider: "instagram", status: "active" },
    ];
    expect(needsReconnect(rows)?.id).toBe("c1");
  });

  it("shows no banner when the provider also has an active connection (re-scan)", () => {
    const rows: Row[] = [
      { id: "c1", provider: "wechat", status: "error" },
      { id: "c2", provider: "wechat", status: "active" },
    ];
    expect(needsReconnect(rows)).toBeUndefined();
  });

  it("shows no banner for a revoked connection (a re-scan replaced it on purpose)", () => {
    const rows: Row[] = [
      { id: "c1", provider: "wechat", status: "revoked" },
      { id: "c2", provider: "wechat", status: "active" },
    ];
    expect(needsReconnect(rows)).toBeUndefined();
  });

  it("another provider's active connection does not hide the banner", () => {
    const rows: Row[] = [
      { id: "c1", provider: "wechat", status: "error" },
      { id: "c2", provider: "instagram", status: "active" },
    ];
    expect(needsReconnect(rows)?.provider).toBe("wechat");
  });

  it("nothing needs reconnect when everything is active or empty", () => {
    expect(needsReconnect([])).toBeUndefined();
    const rows: Row[] = [{ id: "c1", provider: "wechat", status: "active" }];
    expect(needsReconnect(rows)).toBeUndefined();
  });
});

describe("connectionCardState", () => {
  it("shows the active row, not broken, when one exists next to an error row", () => {
    const rows: Row[] = [
      { id: "c1", provider: "wechat", status: "error" },
      { id: "c2", provider: "wechat", status: "active" },
    ];
    expect(connectionCardState(rows)).toEqual({ connection: rows[1], broken: false });
  });

  it("shows the newest row as broken when there is no active one", () => {
    const rows: Row[] = [
      { id: "c1", provider: "wechat", status: "revoked" },
      { id: "c2", provider: "wechat", status: "error" },
    ];
    expect(connectionCardState(rows)).toEqual({ connection: rows[1], broken: true });
  });

  it("empty provider list: no connection, not broken", () => {
    expect(connectionCardState([])).toEqual({ connection: undefined, broken: false });
  });

  it("all rows revoked: no connection, not broken — the card shows Connect", () => {
    // a disconnect (or a re-scan) put every row in revoked: not connected,
    // and never a stale "access expired"
    const rows: Row[] = [
      { id: "c1", provider: "wechat", status: "revoked" },
      { id: "c2", provider: "wechat", status: "revoked" },
    ];
    expect(connectionCardState(rows)).toEqual({ connection: undefined, broken: false });
  });

  it("active next to revoked: the active row, not broken (a re-scan)", () => {
    const rows: Row[] = [
      { id: "c1", provider: "wechat", status: "revoked" },
      { id: "c2", provider: "wechat", status: "active" },
    ];
    expect(connectionCardState(rows)).toEqual({ connection: rows[1], broken: false });
  });
});

describe("connectedCount", () => {
  it("counts active and error rows, not revoked ones", () => {
    const rows: Row[] = [
      { id: "c1", provider: "wechat", status: "active" },
      { id: "c2", provider: "instagram", status: "error" },
      { id: "c3", provider: "wechat", status: "revoked" },
    ];
    expect(connectedCount(rows)).toBe(2);
  });

  it("after disconnecting every app the count is 0 (the home hint returns, Sync now hides)", () => {
    const rows: Row[] = [
      { id: "c1", provider: "wechat", status: "revoked" },
      { id: "c2", provider: "instagram", status: "revoked" },
    ];
    expect(connectedCount(rows)).toBe(0);
  });

  it("no rows at all: 0", () => {
    expect(connectedCount([])).toBe(0);
  });
});

describe("identityLine", () => {
  type IdRow = { id: string; provider: string; status: string; display_name: string | null; last_synced_at: string | null };
  const row = (id: string, name: string | null, status = "active", synced: string | null = null): IdRow => ({
    id,
    provider: "instagram",
    status,
    display_name: name,
    last_synced_at: synced,
  });

  it("one active row: its handle and its sync time", () => {
    const rows = [row("c1", "@brand_a", "active", "2026-12-05T10:00:00Z")];
    expect(identityLine(rows)).toEqual({ handles: "@brand_a", newestSyncedAt: "2026-12-05T10:00:00Z" });
  });

  it("two active rows: both handles joined, the newest sync time wins", () => {
    const rows = [
      row("c1", "@brand_a", "active", "2026-12-05T10:00:00Z"),
      row("c2", "@brand_b", "active", "2026-12-05T11:30:00Z"),
    ];
    expect(identityLine(rows)).toEqual({ handles: "@brand_a · @brand_b", newestSyncedAt: "2026-12-05T11:30:00Z" });
  });

  it("revoked and error rows are never listed", () => {
    const rows = [
      row("c1", "@brand_a", "active", "2026-12-05T10:00:00Z"),
      row("c2", "@brand_old", "revoked", "2026-12-01T09:00:00Z"),
      row("c3", "@brand_err", "error", "2026-12-04T09:00:00Z"),
    ];
    expect(identityLine(rows)).toEqual({ handles: "@brand_a", newestSyncedAt: "2026-12-05T10:00:00Z" });
  });

  it("no active rows: empty handles, no sync time", () => {
    const rows = [row("c1", "@brand_old", "revoked")];
    expect(identityLine(rows)).toEqual({ handles: "", newestSyncedAt: null });
  });

  it("active rows without a sync clock yet: handles still listed, null time", () => {
    const rows = [row("c1", "@brand_a"), row("c2", "@brand_b")];
    expect(identityLine(rows)).toEqual({ handles: "@brand_a · @brand_b", newestSyncedAt: null });
  });
});

describe("identityLine (empty handles)", () => {
  type IdRow = { id: string; provider: string; status: string; display_name: string | null; last_synced_at: string | null };
  const row = (id: string, name: string | null, synced: string | null = null): IdRow => ({
    id,
    provider: "instagram",
    status: "active",
    display_name: name,
    last_synced_at: synced,
  });

  it("a row with no display_name is dropped from the join (no dangling separator)", () => {
    const rows = [row("c1", "@brand_a", "2026-12-05T10:00:00Z"), row("c2", null, "2026-12-05T11:00:00Z")];
    expect(identityLine(rows)).toEqual({ handles: "@brand_a", newestSyncedAt: "2026-12-05T10:00:00Z" });
  });

  it("no handle left at all: empty line, so the card falls back to the badge", () => {
    const rows = [row("c1", null)];
    expect(identityLine(rows)).toEqual({ handles: "", newestSyncedAt: null });
  });
});
