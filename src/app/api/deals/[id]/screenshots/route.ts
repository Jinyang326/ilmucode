import { NextRequest, NextResponse } from "next/server";
import { loadDeal } from "@/lib/dealAccess";
import { getIlmuConfig, IlmuError, readScreenshot } from "@/lib/ilmu";
import { cleanTranscript, joinTranscripts, newLinesAfterOverlap, ScreenshotBodySchema } from "@/lib/screenshot";
import { parsePlainText } from "@/lib/chatImport";
import { redactMessages } from "@/lib/redact";
import { appendToDeal } from "@/lib/ingest/appendToDeal";
import { randomUUID } from "node:crypto";

// screenshots are read one after another, then the new lines are extracted
export const maxDuration = 300;

/**
 * POST /api/deals/:id/screenshots — the owner adds chat screenshots (e.g.
 * Xiaohongshu, which has no export) to this campaign.
 * Body: { images: [{ mimeType, data }] } (ScreenshotBodySchema).
 * Each screenshot is read with ILMU in order; only the lines after the part
 * already saved in this campaign are new, and only those are masked, added
 * and run through the term extraction. Screenshots are never stored.
 * Returns { added, alreadySaved, read }.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const access = await loadDeal(id, "write");
  if (!access.ok) return access.response;
  const { db, deal } = access;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  const parsed = ScreenshotBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "invalid screenshot body" }, { status: 400 });
  }

  try {
    const parts: string[] = [];
    for (const image of parsed.data.images) {
      parts.push(cleanTranscript(await readScreenshot(getIlmuConfig(), image.data, image.mimeType)));
    }
    const transcript = joinTranscripts(parts);
    // masked like the stored messages, so the overlap check compares like with like
    const read = redactMessages(parsePlainText(transcript, "Me"));

    const { data: stored } = await db
      .from("messages")
      .select("sender, body, sent_at")
      .eq("deal_id", id)
      .order("sent_at", { ascending: true });
    const existing = (stored ?? []) as { sender: "creator" | "client"; body: string; sent_at: string }[];
    const fresh = newLinesAfterOverlap(existing, read);
    if (fresh.length === 0) {
      return NextResponse.json({ added: 0, alreadySaved: read.length, read: read.length });
    }

    // screenshots carry no dates: the new lines follow the latest saved message, in order
    const lastSaved = existing.length ? Date.parse(existing[existing.length - 1].sent_at) : 0;
    const start = Math.max(lastSaved + 1000, Date.now() - fresh.length * 1000);
    const r = await appendToDeal(db, {
      dealId: id,
      ownerId: deal.owner_id as string,
      messages: fresh.map((m, i) => ({ sender: m.sender, body: m.body, sentAt: new Date(start + i * 1000) })),
      names: [],
      // one upload = one item the campaign can delete
      source: { kind: "screenshots", ref: randomUUID() },
    });
    return NextResponse.json({ added: r.added, alreadySaved: read.length - fresh.length, read: read.length });
  } catch (e) {
    if (e instanceof IlmuError && e.isBilling) {
      return NextResponse.json(
        { error: "The AI quota or credit is used up, so the screenshots could not be read. Try again later." },
        { status: 503 }
      );
    }
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
