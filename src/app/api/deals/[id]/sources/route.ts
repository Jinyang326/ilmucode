import { NextRequest, NextResponse } from "next/server";
import { loadDeal } from "@/lib/dealAccess";

const KINDS = ["chat", "screenshots", "note", "import", "earlier"] as const;

/**
 * DELETE /api/deals/:id/sources — the owner removes one item she added to the
 * campaign. Body: { kind, ref } (ref null for "earlier"). Its messages go,
 * and the terms taken from them go with them (terms cascade on their source
 * message). Removing a synced chat also stops recording it: the chat is
 * unlinked and marked no, so later messages are not added back.
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const access = await loadDeal(id, "write");
  if (!access.ok) return access.response;
  const { db } = access;

  let body: { kind?: unknown; ref?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  const kind = KINDS.find((k) => k === body.kind);
  const ref = typeof body.ref === "string" && body.ref ? body.ref : null;
  if (!kind || (kind !== "earlier" && !ref)) {
    return NextResponse.json({ error: "kind and ref are required" }, { status: 400 });
  }

  let q = db.from("messages").delete().eq("deal_id", id);
  q = kind === "earlier" ? q.is("source", null) : q.eq("source", kind).eq("source_ref", ref as string);
  const { error } = await q;
  if (error) {
    const hint = /source/.test(error.message) ? " Run supabase/migrations/0008_message_source.sql first." : "";
    return NextResponse.json({ error: error.message + hint }, { status: 500 });
  }

  if (kind === "chat") {
    await db.from("conversations").update({ deal_id: null, consent: "no" }).eq("id", ref as string).eq("deal_id", id);
  }
  return NextResponse.json({ ok: true });
}
