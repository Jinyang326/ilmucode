import { NextRequest, NextResponse } from "next/server";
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
      // "*" so paid_at (migration 0006) comes along when it exists
      .select("*")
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
      const [terms, cards] = await Promise.all([
        // "*" so terms rows carry the addon column (migration 0009) when it
        // exists: without it currentTerms folds an add-on into the main fee
        // line and the home badge can disagree with the deal page
        db.from("terms").select("*, messages(sender, sent_at)").in("deal_id", dealIds),
        db.from("rate_cards").select("deal_id, item, amount").in("deal_id", dealIds),
      ]);
      if (terms.error) throw new Error(terms.error.message);
      if (cards.error) throw new Error(cards.error.message);
      openAlerts = countAlertsPerDeal(
        terms.data ?? [],
        (cards.data ?? []).map((c) => ({ deal_id: c.deal_id as string, item: c.item as string, amount: c.amount }))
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

/**
 * POST /api/deals — signed-in creators only. Body: { name }.
 * Creates an empty campaign with just a name; its chats come in later from
 * the inbox (Yes → add to this campaign).
 */
export async function POST(req: NextRequest) {
  const userId = await currentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Sign in to create a campaign." }, { status: 401 });
  }
  let body: { name?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 120) : "";
  if (!name) {
    return NextResponse.json({ error: "Give the campaign a name." }, { status: 400 });
  }
  try {
    const { data, error } = await supabaseAdmin()
      .from("deals")
      // app_source has no "none"; "paste" is the neutral one until a chat joins
      .insert({ owner_id: userId, client_name: name, app_source: "paste", is_demo: false })
      .select("id, client_name, app_source, created_at, is_demo")
      .single();
    if (error) throw new Error(error.message);
    return NextResponse.json({ deal: data });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
