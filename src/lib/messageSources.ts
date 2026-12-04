/**
 * What was added to a campaign, as items she can delete: one synced chat,
 * one screenshot upload, one WeChat note, one imported chat. Messages saved
 * before sources were recorded form one "Earlier messages" item.
 */

export type SourceKind = "chat" | "screenshots" | "note" | "import" | "earlier";

export type SourceItem = {
  kind: SourceKind;
  /** null only for "earlier" */
  ref: string | null;
  count: number;
  first: string;
  last: string;
};

export function groupSources(
  messages: { source?: string | null; source_ref?: string | null; sent_at: string }[]
): SourceItem[] {
  const map = new Map<string, SourceItem>();
  for (const m of messages) {
    const kind = (m.source && m.source_ref ? m.source : "earlier") as SourceKind;
    const ref = kind === "earlier" ? null : (m.source_ref as string);
    const key = `${kind}|${ref ?? ""}`;
    const item = map.get(key);
    if (!item) {
      map.set(key, { kind, ref, count: 1, first: m.sent_at, last: m.sent_at });
    } else {
      item.count += 1;
      if (m.sent_at < item.first) item.first = m.sent_at;
      if (m.sent_at > item.last) item.last = m.sent_at;
    }
  }
  // oldest first, the way the chat was built up
  return [...map.values()].sort((a, b) => a.first.localeCompare(b.first));
}
