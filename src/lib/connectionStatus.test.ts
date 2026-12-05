import { describe, it, expect } from "vitest";
import { needsReconnect, connectionCardState, connectedCount, type ConnectionLike } from "./connectionStatus";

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
