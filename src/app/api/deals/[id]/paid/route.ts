import { NextRequest, NextResponse } from "next/server";
import { loadDeal } from "@/lib/dealAccess";

/**
 * POST /api/deals/:id/paid — the owner marks the campaign paid (today) or
 * not paid. Body: { paid: boolean }. Feeds "Received last month".
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const access = await loadDeal(id, "write");
  if (!access.ok) return access.response;

  let body: { paid?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  if (typeof body.paid !== "boolean") {
    return NextResponse.json({ error: "paid (true or false) is required" }, { status: 400 });
  }
  const paidAt = body.paid ? new Date().toISOString() : null;
  const { error } = await access.db.from("deals").update({ paid_at: paidAt }).eq("id", id);
  if (error) {
    const hint = error.message.includes("paid_at") ? " Run supabase/migrations/0006_deal_paid_at.sql first." : "";
    return NextResponse.json({ error: error.message + hint }, { status: 500 });
  }
  return NextResponse.json({ paidAt });
}
