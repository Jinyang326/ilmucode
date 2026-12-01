export type DealRow = {
  id: string;
  owner_id: string | null;
  is_demo: boolean;
  client_name: string;
  app_source: string;
  status: string;
  created_at: string;
  updated_at: string;
};

export type AccessMode = "read" | "write";

export type AccessResult = { ok: true } | { ok: false; status: 401 | 403 | 404; error: string };

/**
 * Who may do what with a deal. Pure function, unit-tested.
 * - read: the owner, or anyone for the demo deal
 * - write: the owner only; the demo deal is read-only for everyone
 */
export function canAccess(
  deal: Pick<DealRow, "owner_id" | "is_demo">,
  userId: string | null,
  mode: AccessMode
): AccessResult {
  const isOwner = userId !== null && deal.owner_id === userId;
  if (mode === "read") {
    if (deal.is_demo || isOwner) return { ok: true };
    // do not reveal that someone else's deal exists
    return { ok: false, status: 404, error: "deal not found" };
  }
  if (deal.is_demo) {
    return {
      ok: false,
      status: 403,
      error: "The demo deal is read-only. Sign in and import a chat to try this on your own deal.",
    };
  }
  if (userId === null) return { ok: false, status: 401, error: "Sign in first." };
  if (!isOwner) return { ok: false, status: 404, error: "deal not found" };
  return { ok: true };
}
