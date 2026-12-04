import { NextRequest, NextResponse } from "next/server";
import { currentUserId, supabaseAdmin } from "@/lib/supabase";

/**
 * GET /api/settings → { prescreen } for the signed-in creator.
 * POST /api/settings { prescreen: boolean } — the first-message check
 * (off by default): when on, a new chat's first message from the other
 * person is masked and read once to tell if it is work; only the answer is
 * kept. Applies to chats that arrive after it is turned on.
 */
export async function GET() {
  const userId = await currentUserId();
  if (!userId) return NextResponse.json({ error: "Sign in to see your settings." }, { status: 401 });
  const { data, error } = await supabaseAdmin().from("user_settings").select("prescreen").eq("user_id", userId).maybeSingle();
  // before migration 0007 the table is missing: report the default (off)
  if (error) return NextResponse.json({ prescreen: false, unavailable: true });
  return NextResponse.json({ prescreen: data?.prescreen === true });
}

export async function POST(req: NextRequest) {
  const userId = await currentUserId();
  if (!userId) return NextResponse.json({ error: "Sign in to change your settings." }, { status: 401 });
  let body: { prescreen?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  if (typeof body.prescreen !== "boolean") {
    return NextResponse.json({ error: "prescreen (true or false) is required" }, { status: 400 });
  }
  const { error } = await supabaseAdmin()
    .from("user_settings")
    .upsert({ user_id: userId, prescreen: body.prescreen, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (error) {
    const hint = error.message.includes("user_settings") ? " Run supabase/migrations/0007_brand_signals.sql first." : "";
    return NextResponse.json({ error: error.message + hint }, { status: 500 });
  }
  return NextResponse.json({ prescreen: body.prescreen });
}
