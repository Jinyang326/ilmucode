import { NextRequest, NextResponse } from "next/server";
import { currentUserId, supabaseAdmin } from "@/lib/supabase";
import { checkQrStatus } from "@/lib/providers/wechat";

/**
 * GET /api/connect/wechat/status?qrcode=… — signed-in creators only.
 * Long-polls the QR status (≤ 20 s); on confirmed the connection is stored
 * (bot token sealed, ilink_bot_id, baseurl).
 */
export async function GET(req: NextRequest) {
  const userId = await currentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Sign in to connect WeChat." }, { status: 401 });
  }

  const qrcode = req.nextUrl.searchParams.get("qrcode");
  if (!qrcode) {
    return NextResponse.json({ error: "qrcode is required" }, { status: 400 });
  }

  try {
    const db = supabaseAdmin();
    const r = await checkQrStatus(db, userId, qrcode);
    return NextResponse.json(r);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
