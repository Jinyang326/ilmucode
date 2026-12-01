import { NextRequest, NextResponse } from "next/server";
import { loadDeal } from "@/lib/dealAccess";

/** DELETE /api/deals/:id — delete anytime: removes the deal and its chat. Owner only; the demo deal cannot be deleted. */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const access = await loadDeal(id, "write");
    if (!access.ok) return access.response;
    const { error } = await access.db.from("deals").delete().eq("id", id);
    if (error) throw new Error(error.message);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
