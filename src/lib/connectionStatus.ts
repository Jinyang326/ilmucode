/**
 * "Access expired" banner logic, shared by the inbox page and the Apps tab
 * (unit-tested). A provider counts as needing a reconnect only when it has
 * an error connection and NO active one: a re-scan after "session expired"
 * leaves the old row as error (or revoked) next to a fresh active row, and
 * the app works — no banner.
 */
export type ConnectionLike = { provider: string; status: string };

export function needsReconnect<T extends ConnectionLike>(connections: T[]): T | undefined {
  return connections.find(
    (c) => c.status === "error" && !connections.some((o) => o.provider === c.provider && o.status === "active")
  );
}

/**
 * The row a provider's connection card shows: the active connection when any
 * exists, else the newest (error or revoked) one. The card is "broken"
 * (access expired) only when the provider has no active connection at all.
 * Generic in the row type, so the card keeps every field it renders.
 */
export function connectionCardState<T extends ConnectionLike>(
  connections: T[]
): { connection: T | undefined; broken: boolean } {
  const active = connections.find((c) => c.status === "active");
  const connection = active ?? connections[connections.length - 1];
  return { connection, broken: connection != null && !active };
}
