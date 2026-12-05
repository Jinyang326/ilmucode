import { rangeOf, type MoneyPreset } from "./money";

/**
 * Search, filter and sort for the Campaigns list on the home page. Pure, so
 * the page only renders what it returns and the rules are unit-tested.
 *
 * - Search: every word must appear in the campaign name or its app
 *   (case-insensitive), so "glow ig" finds "Glow Serum" on Instagram.
 * - Time: by latest activity — the last message date, else when the
 *   campaign was created — inside a preset range from money.ts.
 * - Status: open / agreed / paid / needs attention (an open brand ask or a
 *   missing term).
 * - App: one app_source, or all.
 */

export type FilterCard = {
  id: string;
  client_name: string;
  app_source: string;
  created_at: string;
  /** last message day (ISO), null = no messages yet */
  to: string | null;
  fee: number | null;
  feeAgreed: boolean;
  paidAt: string | null;
  openAlerts?: number;
  missing: number;
};

export const CAMPAIGN_TIMES = ["all_time", "this_month", "last_month", "last3", "this_year"] as const;
export type CampaignTime = (typeof CAMPAIGN_TIMES)[number];

export const CAMPAIGN_STATUSES = ["all", "open", "agreed", "paid", "attention"] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

/** recent = latest message first; newest = most recently added campaign first; fee = highest fee first */
export const CAMPAIGN_SORTS = ["recent", "newest", "fee"] as const;
export type CampaignSort = (typeof CAMPAIGN_SORTS)[number];

export type CampaignFilter = {
  q: string;
  time: CampaignTime;
  status: CampaignStatus;
  /** "all" or an app_source value */
  app: string;
  sort: CampaignSort;
};

export const DEFAULT_CAMPAIGN_FILTER: CampaignFilter = { q: "", time: "all_time", status: "all", app: "all", sort: "recent" };

/** How many filters differ from the default (search counts as one); for the badge. */
export function activeFilterCount(f: CampaignFilter): number {
  return (
    (f.q.trim() !== "" ? 1 : 0) +
    (f.time !== "all_time" ? 1 : 0) +
    (f.status !== "all" ? 1 : 0) +
    (f.app !== "all" ? 1 : 0)
  );
}

/** Latest activity: the last message day, else created_at. */
export function lastActivity(c: Pick<FilterCard, "to" | "created_at">): Date {
  const d = new Date(c.to ?? c.created_at);
  return Number.isNaN(d.getTime()) ? new Date(c.created_at) : d;
}

function words(s: string): string[] {
  return s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

const APP_ALIASES: Record<string, string[]> = {
  instagram: ["ig", "insta"],
  whatsapp: ["wa", "whatsapp"],
  wechat: ["wx", "weixin", "微信"],
};

function matchesSearch(c: FilterCard, q: string): boolean {
  const wanted = words(q);
  if (wanted.length === 0) return true;
  const app = c.app_source.toLowerCase();
  const hay = [c.client_name.toLowerCase(), app, ...Object.entries(APP_ALIASES).filter(([k]) => app.includes(k)).flatMap(([, a]) => a)].join(" ");
  return wanted.every((w) => hay.includes(w));
}

function matchesStatus(c: FilterCard, status: CampaignStatus): boolean {
  switch (status) {
    case "all":
      return true;
    case "paid":
      return c.paidAt != null;
    case "agreed":
      return c.paidAt == null && c.feeAgreed;
    case "open":
      return c.paidAt == null && !c.feeAgreed;
    case "attention":
      return (c.openAlerts ?? 0) > 0 || c.missing > 0;
  }
}

export function filterCampaigns<T extends FilterCard>(cards: T[], f: CampaignFilter, now: Date = new Date()): T[] {
  const range = rangeOf(f.time as MoneyPreset, now);
  const out = cards.filter((c) => {
    if (!matchesSearch(c, f.q)) return false;
    if (!matchesStatus(c, f.status)) return false;
    if (f.app !== "all" && c.app_source.toLowerCase() !== f.app.toLowerCase()) return false;
    if (range.from || range.to) {
      const at = lastActivity(c).getTime();
      if (range.from && at < range.from.getTime()) return false;
      if (range.to && at > range.to.getTime()) return false;
    }
    return true;
  });
  const byActivity = (a: T, b: T) => lastActivity(b).getTime() - lastActivity(a).getTime();
  return out.sort((a, b) => {
    if (f.sort === "newest") return b.created_at.localeCompare(a.created_at);
    if (f.sort === "fee") return (b.fee ?? -1) - (a.fee ?? -1) || byActivity(a, b);
    return byActivity(a, b);
  });
}

/** The distinct apps among the cards, for the app chips (in first-seen order). */
export function appsOf(cards: Pick<FilterCard, "app_source">[]): string[] {
  const seen: string[] = [];
  for (const c of cards) if (!seen.some((s) => s.toLowerCase() === c.app_source.toLowerCase())) seen.push(c.app_source);
  return seen;
}
