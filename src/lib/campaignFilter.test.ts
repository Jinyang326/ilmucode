import { describe, expect, it } from "vitest";
import {
  activeFilterCount,
  appsOf,
  DEFAULT_CAMPAIGN_FILTER,
  filterCampaigns,
  shownApp,
  type CampaignFilter,
  type FilterCard,
} from "./campaignFilter";

const NOW = new Date(2026, 11, 15, 12, 0, 0); // 15 Dec 2026, local time

const base: FilterCard = {
  id: "x",
  client_name: "x",
  app_source: "instagram",
  created_at: "2026-12-01T00:00:00.000Z",
  to: null,
  fee: null,
  feeAgreed: false,
  paidAt: null,
  openAlerts: 0,
  missing: 0,
};

const cards: FilterCard[] = [
  { ...base, id: "glow", client_name: "Glow Serum launch", to: "2026-12-10", fee: 800, feeAgreed: true },
  { ...base, id: "kopi", client_name: "Kopi Kaw Raya", app_source: "whatsapp", to: "2026-11-20", fee: 1500, paidAt: "2026-11-25" },
  { ...base, id: "bloom", client_name: "Bloom Hijab", app_source: "wechat", created_at: "2026-06-01T00:00:00.000Z", to: null, openAlerts: 2 },
  { ...base, id: "glowx", client_name: "GlowX travel", to: "2026-12-14", missing: 3 },
];

const f = (over: Partial<CampaignFilter>): CampaignFilter => ({ ...DEFAULT_CAMPAIGN_FILTER, ...over });
const ids = (list: FilterCard[]) => list.map((c) => c.id);

describe("filterCampaigns", () => {
  it("default: everything, latest activity first", () => {
    expect(ids(filterCampaigns(cards, DEFAULT_CAMPAIGN_FILTER, NOW))).toEqual(["glowx", "glow", "kopi", "bloom"]);
  });

  it("search matches words in the name, case-insensitive", () => {
    expect(ids(filterCampaigns(cards, f({ q: "GLOW" }), NOW))).toEqual(["glowx", "glow"]);
    expect(ids(filterCampaigns(cards, f({ q: "serum glow" }), NOW))).toEqual(["glow"]);
    expect(filterCampaigns(cards, f({ q: "nothing-like-this" }), NOW)).toEqual([]);
  });

  it("search also matches the app and its short names", () => {
    expect(ids(filterCampaigns(cards, f({ q: "whatsapp" }), NOW))).toEqual(["kopi"]);
    expect(ids(filterCampaigns(cards, f({ q: "glow ig" }), NOW))).toEqual(["glowx", "glow"]);
    expect(ids(filterCampaigns(cards, f({ q: "微信" }), NOW))).toEqual(["bloom"]);
  });

  it("time uses the last message day, else created_at", () => {
    expect(ids(filterCampaigns(cards, f({ time: "this_month" }), NOW))).toEqual(["glowx", "glow"]);
    expect(ids(filterCampaigns(cards, f({ time: "last_month" }), NOW))).toEqual(["kopi"]);
    expect(ids(filterCampaigns(cards, f({ time: "this_year" }), NOW))).toEqual(["glowx", "glow", "kopi", "bloom"]);
  });

  it("status: open, agreed, paid and needs attention", () => {
    expect(ids(filterCampaigns(cards, f({ status: "paid" }), NOW))).toEqual(["kopi"]);
    expect(ids(filterCampaigns(cards, f({ status: "agreed" }), NOW))).toEqual(["glow"]);
    expect(ids(filterCampaigns(cards, f({ status: "open" }), NOW))).toEqual(["glowx", "bloom"]);
    expect(ids(filterCampaigns(cards, f({ status: "attention" }), NOW))).toEqual(["glowx", "bloom"]);
  });

  it("app filter is exact (case-insensitive)", () => {
    expect(ids(filterCampaigns(cards, f({ app: "WeChat" }), NOW))).toEqual(["bloom"]);
  });

  it("app \"other\" matches paste, screenshots and Xiaohongshu, not the three named apps", () => {
    const more = [
      ...cards,
      { ...base, id: "paste", app_source: "paste" },
      { ...base, id: "shots", app_source: "screenshots" },
      { ...base, id: "xhs", app_source: "xiaohongshu" },
    ];
    expect(ids(filterCampaigns(more, f({ app: "other" }), NOW)).sort()).toEqual(["paste", "shots", "xhs"]);
  });

  it("filters combine", () => {
    expect(ids(filterCampaigns(cards, f({ q: "glow", status: "open", time: "this_month" }), NOW))).toEqual(["glowx"]);
  });

  it("sort by fee puts campaigns without a fee last", () => {
    expect(ids(filterCampaigns(cards, f({ sort: "fee" }), NOW))).toEqual(["kopi", "glow", "glowx", "bloom"]);
  });

  it("sort by newest uses created_at", () => {
    expect(ids(filterCampaigns(cards, f({ sort: "newest" }), NOW)).at(-1)).toBe("bloom");
  });

  it("does not change the input array", () => {
    const copy = [...cards];
    filterCampaigns(cards, f({ sort: "fee" }), NOW);
    expect(cards).toEqual(copy);
  });
});

describe("activeFilterCount / appsOf", () => {
  it("counts filters that differ from the default; sort does not count", () => {
    expect(activeFilterCount(DEFAULT_CAMPAIGN_FILTER)).toBe(0);
    expect(activeFilterCount(f({ q: "  ", sort: "fee" }))).toBe(0);
    expect(activeFilterCount(f({ q: "glow", time: "last3", status: "paid", app: "instagram" }))).toBe(4);
  });

  it("lists each app once, in first-seen order", () => {
    expect(appsOf([...cards, { app_source: "Instagram" }])).toEqual(["instagram", "whatsapp", "wechat"]);
  });
});

describe("shownApp", () => {
  it("reads screenshots when every message came from screenshots", () => {
    expect(shownApp("paste", ["screenshots", "screenshots"])).toBe("screenshots");
  });
  it("keeps the stored app otherwise", () => {
    expect(shownApp("paste", ["screenshots", "import"])).toBe("paste");
    expect(shownApp("whatsapp", [])).toBe("whatsapp");
  });
});
