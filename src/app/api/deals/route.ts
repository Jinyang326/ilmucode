import { NextResponse } from "next/server";
import { currentUserId, supabaseAdmin } from "@/lib/supabase";
import { countAlertsPerDeal } from "@/lib/alerts";

/**
 * GET /api/deals — the demo deal plus the signed-in creator's own deals, each
 * with its count of open brand asks. The badge counts the same alerts the
 * deal page banner shows (one shared function), from a fixed number of
 * queries over her deals' terms, rate cards and outcomes — never one query
 * per deal. Works without login (demo only).
 */
export async function GET() {
  try {
    const userId = await currentUserId();
    const db = supabaseAdmin();
    let query = db
      .from("deals")
      .select("id, client_name, app_source, created_at, is_demo")
      .order("created_at", { ascending: false });
    // userId comes from a verified session token, so it is safe in the filter
    query = userId ? query.or(`is_demo.eq.true,owner_id.eq.${userId}`) : query.eq("is_demo", true);
    const { data, error } = await query;
    if (error) throw new Error(error.message);

    // open-ask counts for the home cards, scoped to HER deals only
    let openAlerts: Record<string, number> = {};
    const mine = (data ?? []).filter((d) => !d.is_demo);
    if (userId && mine.length > 0) {
      const dealIds = mine.map((d) => d.id as string);
      const [terms, cards, outcomes] = await Promise.all([
        db.from("terms").select("id, deal_id, kind, description, status, amount, created_at, updated_at, messages(sender, sent_at)").in("deal_id", dealIds),
        db.from("rate_cards").select("deal_id, item, amount").in("deal_id", dealIds),
        db.from("outcome_log").select("deal_id, flag_kind, created_at").in("deal_id", dealIds),
      ]);
      if (terms.error) throw new Error(terms.error.message);
      if (cards.error) throw new Error(cards.error.message);
      if (outcomes.error) throw new Error(outcomes.error.message);
      openAlerts = countAlertsPerDeal(
        terms.data ?? [],
        (cards.data ?? []).map((c) => ({ deal_id: c.deal_id as string, item: c.item as string, amount: c.amount })),
        (outcomes.data ?? []).map((o) => ({
          deal_id: o.deal_id as string,
          flag_kind: o.flag_kind as string,
          created_at: o.created_at as string,
        }))
      );
    }

    return NextResponse.json({
      deals: (data ?? []).map((d) => ({ ...d, openAlerts: openAlerts[d.id] ?? 0 })),
      signedIn: userId !== null,
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
