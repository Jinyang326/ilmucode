import { NextResponse } from "next/server";
import { currentUserId, supabaseAdmin } from "@/lib/supabase";
import { ownedByAnotherUser } from "@/lib/connectionOwner";
import {
  connectPhoneNumber,
  createWhatsAppSetupLink,
  findCustomerPhoneNumber,
  findKapsoCustomer,
} from "@/lib/providers/kapso";

/**
 * POST /api/connect/whatsapp-business — signed-in creators only.
 * First a repair: if the Kapso customer for this user already has a WhatsApp
 * number (connected before the webhook route was live), the connection and
 * the per-number message webhook are created right away — the same code the
 * webhook runs — and { connected: true } is answered. A number another user
 * already linked (whatever that row's status) answers 409: a connection row
 * must never change owner. Otherwise a coexistence setup link is returned.
 * Body { "add": true } ("Add another number") skips the repair and always
 * returns a setup link, so a second number can join her first.
 */
export async function POST(req?: Request) {
  const userId = await currentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Sign in to connect WhatsApp Business." }, { status: 401 });
  }

  // no body, or not JSON, is the plain Connect
  const add = req
    ? await req
        .json()
        .then((b: { add?: unknown } | null) => b?.add === true)
        .catch(() => false)
    : false;

  try {
    const db = supabaseAdmin();
    // find (never create) the customer; a number connected before the webhook
    // route existed is picked up here instead — skipped when adding a number
    const customerId = add ? null : await findKapsoCustomer(userId);
    if (customerId) {
      const phoneNumberId = await findCustomerPhoneNumber(customerId);
      if (phoneNumberId) {
        // the number's row must belong to her — a row owned by another user
        // (whatever its status) is never taken over
        if (await ownedByAnotherUser(db, "whatsapp_business", phoneNumberId, userId)) {
          return NextResponse.json(
            { error: "This WhatsApp number is already linked to another BriefCheck account." },
            { status: 409 }
          );
        }
        // a reconnect after a disconnect: this user's revoked row for this
        // number goes back to active (scoped to her rows only — never
        // another user's). connectPhoneNumber then repairs the webhook.
        const { error: reactivateError } = await db
          .from("connections")
          .update({ status: "active" })
          .eq("user_id", userId)
          .eq("provider", "whatsapp_business")
          .eq("external_account_id", phoneNumberId)
          .eq("status", "revoked");
        // never answer connected: true when the row could not be reactivated
        if (reactivateError) throw new Error(reactivateError.message);
        await connectPhoneNumber(db, phoneNumberId, customerId);
        return NextResponse.json({ connected: true });
      }
    }
    const linkUrl = await createWhatsAppSetupLink(userId);
    // the phone-number-created webhook maps Kapso's customer back to the
    // user by external_customer_id, so nothing is stored here
    return NextResponse.json({ linkUrl });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
