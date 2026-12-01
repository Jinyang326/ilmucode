import { NextRequest, NextResponse } from "next/server";
import { coverageGaps } from "@/lib/chatImport";
import { supabaseAdmin } from "@/lib/supabase";

/**
 * GET /api/deals/:id — full deal payload for the ledger screen:
 * deal, messages (timeline), terms (ledger), rate card, coverage check and
 * the RM protected total. Demo deals work without login.
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const db = supabaseAdmin();
    const { data: deal } = await db.from("deals").select().eq("id", id).single();
    if (!deal) return NextResponse.json({ error: "deal not found" }, { status: 404 });

    const [messages, terms, card, outcomes] = await Promise.all([
      db.from("messages").select().eq("deal_id", id).order("sent_at"),
      db.from("terms").select("*, messages(body, sent_at, sender)").eq("deal_id", id).order("created_at"),
      db.from("rate_cards").select().eq("deal_id", id).order("created_at"),
      db.from("outcome_log").select().eq("deal_id", id).order("created_at"),
    ]);

    const dates = [
      ...new Set((messages.data ?? []).map((m) => m.sent_at.slice(0, 10))),
    ].sort();

    return NextResponse.json({
      deal,
      messages: messages.data ?? [],
      terms: terms.data ?? [],
      rateCard: card.data ?? [],
      outcomes: outcomes.data ?? [],
      coverage: {
        app: deal.app_source,
        dates,
        gaps: coverageGaps(dates),
      },
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
