import { NextRequest, NextResponse } from "next/server";
import { currentUserId, supabaseAdmin } from "@/lib/supabase";

/**
 * POST /api/connect/disconnect — signed-in creators only.
 * Body JSON: { "provider": "instagram" | "whatsapp_business" | "wechat" }.
 *
 * Revokes this user's rows for that provider (status = 'revoked',
 * token_encrypted = null) — never deletes them: conversations and
 * inbox_items cascade on delete, and her notes must stay. Rows already
 * revoked are left alone, so the answer is the number of rows changed
 * (0 is fine: it was already disconnected). A non-JSON content type is a
 * 415, so a plain cross-site form post cannot disconnect anything.
 */
const PROVIDERS = new Set(["instagram", "whatsapp_business", "wechat"]);

export async function POST(req: NextRequest) {
  const userId = await currentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Sign in to disconnect." }, { status: 401 });
  }

  const contentType = req.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }

  let body: { provider?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  if (typeof body.provider !== "string" || !PROVIDERS.has(body.provider)) {
    return NextResponse.json(
      { error: "provider must be instagram, whatsapp_business or wechat" },
      { status: 400 }
    );
  }

  try {
    const db = supabaseAdmin();
    const { data, error } = await db
      .from("connections")
      .update({ status: "revoked", token_encrypted: null })
      .eq("user_id", userId)
      .eq("provider", body.provider)
      .neq("status", "revoked")
      .select("id");
    if (error) throw new Error(error.message);
    return NextResponse.json({ disconnected: (data ?? []).length });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
