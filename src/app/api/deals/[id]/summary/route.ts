import { NextRequest, NextResponse } from "next/server";
import { loadDeal } from "@/lib/dealAccess";
import { getDealSummary } from "@/lib/ingest/summary";
import { IlmuError } from "@/lib/ilmu";

// a fresh summary is one ILMU call (two with the fallback model)
export const maxDuration = 60;

/**
 * GET /api/deals/:id/summary — the ledger's short summary of the deal:
 * { summary, mentions, messageCount, updatedAt } or { summary: null } when
 * the deal has no messages. Same access as the deal itself (owner, or anyone
 * for the demo deal). Cached on the deal until its message count changes.
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const access = await loadDeal(id, "read");
    if (!access.ok) return access.response;
    const r = await getDealSummary(access.db, access.deal as never);
    return NextResponse.json(r ?? { summary: null });
  } catch (e) {
    const status = e instanceof IlmuError && e.isBilling ? 402 : 502;
    return NextResponse.json({ error: `Couldn't write the summary: ${(e as Error).message}` }, { status });
  }
}
