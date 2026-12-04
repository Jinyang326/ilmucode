import { NextRequest, NextResponse } from "next/server";
import { loadDeal } from "@/lib/dealAccess";

/**
 * DELETE /api/deals/:id/messages — the owner deletes the messages she picked.
 * Body: { ids: string[] } (at most 500). Only messages of this campaign are
 * touched; the terms taken from them go with them (terms cascade on their
 * source message). Returns { deleted }.
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const access = await loadDeal(id, "write");
  if (!access.ok) return access.response;

  let body: { ids?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  const ids = Array.isArray(body.ids)
    ? [...new Set(body.ids.filter((x): x is string => typeof x === "string" && x.length > 0))].slice(0, 500)
    : [];
  if (ids.length === 0) return NextResponse.json({ error: "pick at least one message" }, { status: 400 });

  // the deal_id filter keeps another campaign's messages out of reach
  const { data, error } = await access.db.from("messages").delete().eq("deal_id", id).in("id", ids).select("id");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ deleted: (data ?? []).length });
}
