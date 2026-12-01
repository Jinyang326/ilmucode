import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";

/** GET /api/deals — list deals (demo deal included, works without login). */
export async function GET() {
  try {
    const db = supabaseAdmin();
    const { data, error } = await db
      .from("deals")
      .select("id, client_name, app_source, created_at, is_demo")
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return NextResponse.json({ deals: data ?? [] });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
