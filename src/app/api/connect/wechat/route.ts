import { NextResponse } from "next/server";
import { currentUserId } from "@/lib/supabase";
import { getBotQrCode } from "@/lib/providers/wechat";

/**
 * POST /api/connect/wechat — signed-in creators only.
 * Returns the QR (base64 image + code) for the page to show; the status
 * endpoint polls until she confirms on her phone.
 */
export async function POST() {
  const userId = await currentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Sign in to connect WeChat." }, { status: 401 });
  }

  try {
    const qr = await getBotQrCode();
    return NextResponse.json({ qrcode: qr.qrcode, qrcodeImgContent: qr.qrcode_img_content });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
