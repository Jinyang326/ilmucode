import { NextResponse } from "next/server";
import { canAccess, type AccessMode, type DealRow } from "./dealRules";
import { currentUserId, supabaseAdmin } from "./supabase";

/**
 * Load a deal and check access in one step. Every API route that touches a
 * deal goes through here, because the admin client bypasses row-level security.
 * Returns the deal and the admin client, or a ready error response.
 */
export async function loadDeal(
  dealId: string,
  mode: AccessMode
): Promise<
  | { ok: true; deal: DealRow; userId: string | null; db: ReturnType<typeof supabaseAdmin> }
  | { ok: false; response: NextResponse }
> {
  if (!dealId) {
    return { ok: false, response: NextResponse.json({ error: "dealId is required" }, { status: 400 }) };
  }
  const userId = await currentUserId();
  const db = supabaseAdmin();
  const { data: deal } = await db.from("deals").select().eq("id", dealId).maybeSingle();
  if (!deal) return { ok: false, response: NextResponse.json({ error: "deal not found" }, { status: 404 }) };
  const access = canAccess(deal as DealRow, userId, mode);
  if (!access.ok) {
    return { ok: false, response: NextResponse.json({ error: access.error }, { status: access.status }) };
  }
  return { ok: true, deal: deal as DealRow, userId, db };
}
