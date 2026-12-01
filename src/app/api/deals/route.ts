import { NextResponse } from "next/server";
import { currentUserId, supabaseAdmin } from "@/lib/supabase";

/** GET /api/deals — the demo deal plus the signed-in creator's own deals. Works without login (demo only). */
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
    return NextResponse.json({ deals: data ?? [], signedIn: userId !== null });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
