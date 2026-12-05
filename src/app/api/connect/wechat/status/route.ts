import { NextRequest, NextResponse } from "next/server";
import { currentUserId, supabaseAdmin } from "@/lib/supabase";
import { checkQrStatus, isAllowedIlinkHost } from "@/lib/providers/wechat";

/** The QR status long-poll can wait up to 35 s, so allow a longer run. */
export const maxDuration = 60;

/**
 * GET /api/connect/wechat/status?qrcode=…&host=…&verify_code=… — signed-in
 * creators only. Long-polls the QR status (≤ 35 s); on confirmed the
 * connection is stored (bot token sealed, ilink_bot_id, baseurl) and her
 * older WeChat connections are marked revoked — unless `add=1` ("Add another
 * account"), which keeps them. `host` is the redirect host
 * an earlier poll returned (only a Tencent host is accepted); `verify_code`
 * is the number WeChat shows on her phone.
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
  const host = req.nextUrl.searchParams.get("host") ?? undefined;
  if (host && !isAllowedIlinkHost(host)) {
    return NextResponse.json({ error: "host is not allowed" }, { status: 400 });
  }
  const verifyCode = req.nextUrl.searchParams.get("verify_code") ?? undefined;
  const keepOthers = req.nextUrl.searchParams.get("add") === "1";
  if (verifyCode && !/^\d+$/.test(verifyCode)) {
    return NextResponse.json({ error: "verify_code must be digits" }, { status: 400 });
  }

  try {
    const db = supabaseAdmin();
    const r = await checkQrStatus(db, userId, qrcode, { host, verifyCode, keepOthers });
    return NextResponse.json(r);
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
