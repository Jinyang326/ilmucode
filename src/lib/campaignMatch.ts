/**
 * Which of her campaigns a new chat probably belongs to, by name: the
 * person's name or handle and a campaign name share a distinctive word
 * ("Glow Beauty Official" ~ "Glow Serum launch"). Generic words (official,
 * shop, my, sdn bhd...) never count. Returns the best campaign id, or null
 * when nothing shares a word — then "Create a new campaign" stays chosen.
 */

const GENERIC = new Set([
  "official", "shop", "store", "my", "malaysia", "sdn", "bhd", "co", "the", "and", "of", "by", "group",
  "brand", "studio", "beauty", "pr", "agency", "media", "marketing", "team", "hq", "global", "asia",
  "launch", "campaign", "collab", "video", "post", "reel", "new", "kl",
]);

export function nameTokens(text: string | null | undefined): string[] {
  if (!text) return [];
  return text
    // split words like GlowBeauty before lowercasing; handles split on _ and .
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9一-鿿]+/)
    .filter((t) => t.length >= 3 && !GENERIC.has(t) && !/^\d+$/.test(t));
}

export function bestCampaignMatch(
  names: (string | null | undefined)[],
  campaigns: { id: string; client_name: string }[]
): string | null {
  const mine = new Set(names.flatMap(nameTokens));
  if (mine.size === 0) return null;
  let best: { id: string; shared: number } | null = null;
  for (const c of campaigns) {
    const shared = nameTokens(c.client_name).filter((t) => mine.has(t)).length;
    if (shared > 0 && (!best || shared > best.shared)) best = { id: c.id, shared };
  }
  return best?.id ?? null;
}
