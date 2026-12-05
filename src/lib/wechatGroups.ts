/**
 * WeChat notes in the inbox, one card per sender: every unassigned item a
 * WeChat account sent to the ClawBot of one connection becomes a single
 * card ("4 messages"), filed together to one campaign. The sender is the
 * message's from_user_id, stored on the item (migration 0012). Items saved
 * before 0012 have no sender: they group per connection.
 *
 * Pure, so /api/inbox only returns what this computes (unit-tested).
 */

export type GroupableItem = {
  id: string;
  connection_id: string;
  sender?: string | null;
  kind: string | null;
  masked_text: string;
  created_at: string;
};

export type NoteGroup = {
  /** the newest item's id: the card's key */
  id: string;
  /** every item in the group, oldest first (the order they are filed in) */
  itemIds: string[];
  /** "image" when every item is a screenshot, else "text" */
  kind: "text" | "image";
  /** the sender's WeChat id, null for items saved before migration 0012 */
  sender: string | null;
  count: number;
  /** up to the 3 newest items, each cut to 120 characters, oldest first */
  preview: string[];
  /** the newest item's time */
  createdAt: string;
};

const PREVIEW_ITEMS = 3;
const PREVIEW_CHARS = 120;

export function groupNotes(items: GroupableItem[]): NoteGroup[] {
  const groups = new Map<string, GroupableItem[]>();
  for (const it of items) {
    const key = `${it.connection_id}|${it.sender ?? ""}`;
    const list = groups.get(key);
    if (list) list.push(it);
    else groups.set(key, [it]);
  }
  const out: NoteGroup[] = [];
  for (const list of groups.values()) {
    const sorted = [...list].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    const newest = sorted[sorted.length - 1];
    out.push({
      id: newest.id,
      itemIds: sorted.map((i) => i.id),
      kind: sorted.every((i) => i.kind === "image") ? "image" : "text",
      sender: newest.sender ?? null,
      count: sorted.length,
      preview: sorted
        .slice(-PREVIEW_ITEMS)
        .map((i) => i.masked_text.slice(0, PREVIEW_CHARS))
        .filter((p) => p.trim() !== ""),
      createdAt: newest.created_at,
    });
  }
  // newest card first, like the list it replaces
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** A short, readable tag for a sender id when several senders have cards ("…a1b2"). */
export function shortSender(sender: string | null): string {
  if (!sender) return "";
  const core = sender.split("@")[0];
  return core.length <= 6 ? core : `…${core.slice(-4)}`;
}
