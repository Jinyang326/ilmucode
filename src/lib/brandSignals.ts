/**
 * "Is this person a brand?" for an inbox card, from signals that need no
 * chat text: verified, follower count, a business/creator account, and
 * brand or agency words in the name, username or bio — plus the optional
 * first-message check when she turned it on. Brands also write from personal
 * accounts or through agents, headhunters and talent agencies, so agency
 * words count as brand, and a low score never means "personal": the card
 * just stays in "Other chats" for her to decide.
 */

/** Words that suggest a brand, a shop, or an agent acting for one. */
const BRAND_WORDS = [
  "official", "brand", "shop", "store", "sdn bhd", "sdn. bhd", "enterprise", "boutique", "studio", "cosmetics", "beauty",
  "品牌", "官方", "旗舰",
];
const AGENT_WORDS = [
  "agency", "pr", "talent", "management", "mgmt", "marketing", "media", "collab", "collaboration", "influencer",
  "kol", "partnership", "recruit", "headhunt", "hiring", "campaign",
  "合作", "商务", "推广", "经纪", "猎头", "代理", "招募",
];

/** The brand/agency words found in any of the given texts (deduped, in list order). */
export function brandKeywords(...texts: (string | null | undefined)[]): string[] {
  const hay = texts.filter(Boolean).join(" \n ").toLowerCase();
  if (!hay) return [];
  const found: string[] = [];
  for (const w of [...BRAND_WORDS, ...AGENT_WORDS]) {
    // latin words match whole words (so "pr" is not inside "price"); CJK words match anywhere
    const latin = /^[a-z. ]+$/.test(w);
    const hit = latin
      ? new RegExp(`(^|[^a-z])${w.replace(/[.]/g, "\\.").replace(/ /g, "\\s*")}([^a-z]|$)`).test(hay)
      : hay.includes(w);
    if (hit && !found.includes(w)) found.push(w);
  }
  return found;
}

export type BrandInput = {
  peer_verified?: boolean | null;
  peer_followers?: number | null;
  peer_professional?: boolean | null;
  peer_keywords?: string[] | null;
  prescreen_work?: boolean | null;
  prescreen_reason?: string | null;
};

export type BrandRead = { score: number; likely: boolean; reasons: string[] };

function followers(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M followers`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k followers`;
  return `${n} followers`;
}

/** Score the signals; likely = score >= 2. Every point comes with a reason she can read. */
export function brandScore(c: BrandInput): BrandRead {
  let score = 0;
  const reasons: string[] = [];
  if (c.prescreen_work === true) {
    score += 3;
    reasons.push(c.prescreen_reason ? `First message: ${c.prescreen_reason}` : "First message is about work");
  } else if (c.prescreen_work === false) {
    score -= 2;
  }
  if (c.peer_professional) {
    score += 2;
    reasons.push("Business or creator account");
  }
  if (c.peer_verified) {
    score += 2;
    reasons.push("Verified");
  }
  const f = c.peer_followers ?? 0;
  if (f >= 10_000) {
    score += 1;
    reasons.push(followers(f));
  } else if (f >= 1_000 && reasons.length > 0) {
    reasons.push(followers(f));
  }
  const words = (c.peer_keywords ?? []).slice(0, 3);
  if (words.length > 0) {
    score += Math.min(words.length, 2);
    reasons.push(`Profile says ${words.map((w) => `“${w}”`).join(", ")}`);
  }
  return { score, likely: score >= 2, reasons };
}
