import { NextRequest, NextResponse } from "next/server";
import { after } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { parseWebhookEvents, verifyWebhookSignature } from "@/lib/providers/kapso";
import { handleKapsoEvent } from "@/lib/providers/kapsoEvents";

// the webhook answers at once; the after() work runs the ILMU extraction,
// which needs the full Vercel Hobby budget
export const maxDuration = 300;

/**
 * POST /api/webhooks/kapso — Kapso's webhook receiver.
 * Verifies X-Webhook-Signature (hex HMAC-SHA256 of the raw body, timing-safe;
 * 403 when bad), drops repeats by X-Idempotency-Key in channel_events,
 * returns 200 at once and processes in after().
 */

export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const signature = req.headers.get("x-webhook-signature");
  if (!verifyWebhookSignature(rawBody, signature)) {
    return NextResponse.json({ error: "invalid signature" }, { status: 403 });
  }

  const idempotencyKey = req.headers.get("x-idempotency-key");
  const eventName = req.headers.get("x-webhook-event");
  if (!idempotencyKey) {
    return NextResponse.json({ error: "missing idempotency key" }, { status: 400 });
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }

  const events = parseWebhookEvents(eventName, body);
  if (events.length === 0) {
    return NextResponse.json({ error: "missing event name" }, { status: 400 });
  }

  // drop retries: insert returns nothing when (source, event_id) already exists.
  // Only a unique violation (23505) is a duplicate; any other storage error
  // answers 500 so Kapso retries
  const { data: seen, error: seenErr } = await supabaseAdmin()
    .from("channel_events")
    .insert({ source: "kapso", event_id: idempotencyKey })
    .select("event_id");
  if (seenErr) {
    if (seenErr.code === "23505") return NextResponse.json({ ok: true, duplicate: true });
    console.error(`kapso webhook: event storage failed: ${seenErr.message}`);
    return NextResponse.json({ error: "could not record the event" }, { status: 500 });
  }
  if (!seen || seen.length === 0) {
    return NextResponse.json({ ok: true, duplicate: true });
  }

  after(async () => {
    // errors are logged server-side only; Kapso retries on non-200, but the
    // duplicate drop above already answered 200
    try {
      const db = supabaseAdmin();
      for (const event of events) {
        await handleKapsoEvent(db, event);
      }
    } catch (e) {
      console.error(`kapso webhook: ${(e as Error).message}`);
    }
  });

  return NextResponse.json({ ok: true });
}
