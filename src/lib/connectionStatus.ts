/**
 * "Access expired" banner logic, shared by the inbox page and the Apps tab
 * (unit-tested). A provider counts as needing a reconnect only when it has
 * an error connection and NO active one: a re-scan after "session expired"
 * leaves the old row as error (or revoked) next to a fresh active row, and
 * the app works — no banner.
 *
 * Revoked rows are ignored entirely (a disconnect or a re-scan put them
 * there): all rows revoked or none at all reads as "not connected" — the
 * card shows Connect, never a stale banner. An error row with no active row
 * is still broken: that is an access expiry, not a choice.
 */
export type ConnectionLike = { provider: string; status: string };

export function needsReconnect<T extends ConnectionLike>(connections: T[]): T | undefined {
  return connections.find(
    (c) => c.status === "error" && !connections.some((o) => o.provider === c.provider && o.status === "active")
  );
}

/**
 * The row a provider's connection card shows: the active connection when any
 * exists, else the newest error one (revoked rows are skipped — they read as
 * not connected). The card is "broken" (access expired) only when the
 * provider has an error row and no active one. Generic in the row type, so
 * the card keeps every field it renders.
 */
export function connectionCardState<T extends ConnectionLike>(
  connections: T[]
): { connection: T | undefined; broken: boolean } {
  const rows = connections.filter((c) => c.status !== "revoked");
  const active = rows.find((c) => c.status === "active");
  const connection = active ?? rows[rows.length - 1];
  return { connection, broken: connection != null && !active };
}

/**
 * How many apps count as connected: every row whose status is not revoked
 * (active, or error — an expired access she may still reconnect from). Only
 * revoked rows (her own disconnects, or a re-scan's leftovers) do not count,
 * so disconnecting every app returns the home hint and hides Sync now.
 */
export function connectedCount(connections: ConnectionLike[]): number {
  return connections.filter((c) => c.status !== "revoked").length;
}

/** A row the identity line can name: its handle and sync clock. */
export type IdentityRow = ConnectionLike & {
  display_name: string | null;
  last_synced_at: string | null;
};

/**
 * The Apps card's identity line for one provider with several accounts:
 * every ACTIVE row's handle joined with " · " (e.g. "@brand_a · @brand_b"),
 * with the newest last_synced_at of those rows so the sync clock reads the
 * freshest account. Revoked and error rows are never listed, and a row with
 * no display_name is skipped too — never a " · " with an empty side. No
 * handle left at all returns an empty line, and the caller falls back to
 * the single-connection badge.
 */
export function identityLine(connections: IdentityRow[]): { handles: string; newestSyncedAt: string | null } {
  const active = connections.filter((c) => c.status === "active" && (c.display_name ?? "").trim() !== "");
  const handles = active.map((c) => c.display_name as string).join(" · ");
  const times = active.map((c) => c.last_synced_at).filter((t): t is string => t != null);
  return { handles, newestSyncedAt: times.length ? times.reduce((a, b) => (a > b ? a : b)) : null };
}
