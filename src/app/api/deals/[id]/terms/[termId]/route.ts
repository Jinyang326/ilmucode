import { NextRequest, NextResponse } from "next/server";
import { loadDeal } from "@/lib/dealAccess";
import { isTermId, parseTermEdit, toTermUpdate } from "@/lib/termEdit";

/** PATCH /api/deals/:id/terms/:termId — edit one term of the deal. Owner only; the demo deal stays read-only. */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; termId: string }> }
) {
  try {
    const { id, termId } = await params;
    // a non-UUID termId would make Postgres error on the update; treat it as not found
    if (!isTermId(termId)) return NextResponse.json({ error: "term not found" }, { status: 404 });
    const access = await loadDeal(id, "write");
    if (!access.ok) return access.response;
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
    }
    const parsed = parseTermEdit(body);
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    const { data: terms, error } = await access.db
      .from("terms")
      .update(toTermUpdate(parsed.patch))
      .eq("id", termId)
      .eq("deal_id", id)
      .select();
    if (error) throw new Error(error.message);
    if (!terms || terms.length === 0) {
      return NextResponse.json({ error: "term not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true, term: terms[0] });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
