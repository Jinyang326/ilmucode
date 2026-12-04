import { NextResponse } from "next/server";
import QRCode from "qrcode";
import { currentUserId } from "@/lib/supabase";
import { getBotQrCode, isAllowedIlinkHost } from "@/lib/providers/wechat";

/**
 * POST /api/connect/wechat — signed-in creators only.
 * iLink returns the QR as a link (a *.weixin.qq.com URL), so we render that
 * link into a PNG data URL for the page to show; the status endpoint polls
 * until she confirms on her phone.
 */
export async function POST() {
  const userId = await currentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Sign in to connect WeChat." }, { status: 401 });
  }

  try {
    const qr = await getBotQrCode();
    const url = qr.qrcode_img_content;
    if (!isAllowedIlinkHost(url)) {
      return NextResponse.json({ error: "WeChat returned an unexpected QR link." }, { status: 502 });
    }
    const qrImage = await QRCode.toDataURL(url, { width: 384, margin: 1 });
    return NextResponse.json({ qrcode: qr.qrcode, qrImage, qrUrl: url });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
