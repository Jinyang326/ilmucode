import { NextRequest, NextResponse } from "next/server";
import { currentUserId, supabaseAdmin } from "@/lib/supabase";

/** GET /api/deals — the demo deal plus the signed-in creator's own deals. Works without login (demo only). */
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
    return NextResponse.json({ deals: data ?? [], signedIn: userId !== null });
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
