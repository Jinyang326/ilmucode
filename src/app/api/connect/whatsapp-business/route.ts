import { NextResponse } from "next/server";
import { currentUserId } from "@/lib/supabase";
import { createWhatsAppSetupLink } from "@/lib/providers/kapso";

/**
 * POST /api/connect/whatsapp-business — signed-in creators only.
 * Creates (or reuses) the Kapso customer for the user and returns the
 * coexistence setup link URL for her to open. The phone-number-created
 * webhook stores the connection when she finishes the setup.
 */
export async function POST() {
  const userId = await currentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Sign in to connect WhatsApp Business." }, { status: 401 });
  }

  try {
    const linkUrl = await createWhatsAppSetupLink(userId);
    // the phone-number-created webhook maps Kapso's customer back to the
    // user by external_customer_id, so nothing is stored here
    return NextResponse.json({ linkUrl });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
