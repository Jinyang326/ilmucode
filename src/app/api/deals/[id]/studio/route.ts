import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { loadDeal } from "@/lib/dealAccess";
import { priceOfTerms } from "@/lib/dealPrice";
import { IlmuError, writeCampaignContent } from "@/lib/ilmu";
import { redact } from "@/lib/redact";

export const maxDuration = 300;
type Context = { params: Promise<{ id: string }> };

const draftSchema = z.object({
  format: z.enum(["ideas", "script", "caption"]),
  tone: z.enum(["natural", "malaysian", "playful", "professional"]),
  language: z.enum(["Chinese", "English", "Bahasa Melayu"]),
  notes: z.string().trim().max(1500),
});

const scheduleSchema = z.object({
  shoot_date: z.iso.date().nullable(),
  submission_deadline: z.iso.date().nullable(),
});

export async function PATCH(req: NextRequest, { params }: Context) {
  const { id } = await params;
  const access = await loadDeal(id, "write");
  if (!access.ok) return access.response;
  const input = scheduleSchema.safeParse(await req.json().catch(() => null));
  if (!input.success) return NextResponse.json({ error: "Invalid dates" }, { status: 400 });
  const { error } = await access.db.from("deals").update(input.data)
    .eq("id", id).eq("owner_id", access.userId).eq("is_demo", false);
  return NextResponse.json({ saved: !error }, { status: error ? 503 : 200 });
}

export async function POST(req: NextRequest, { params }: Context) {
  const { id } = await params;
  const access = await loadDeal(id, "write");
  if (!access.ok) return access.response;
  const input = draftSchema.safeParse(await req.json().catch(() => null));
  if (!input.success) return NextResponse.json({ error: "Invalid draft settings" }, { status: 400 });

  const { data, error } = await access.db.from("terms")
    .select("*, messages(sent_at)").eq("deal_id", id).order("created_at", { ascending: false });
  if (error) return NextResponse.json({ error: "Could not load brief" }, { status: 503 });
  const { grouped } = priceOfTerms(data ?? []);
  const requirements = grouped.current
    .filter((term) => ["deliverable", "deadline", "revisions", "other"].includes(term.kind) && term.status !== "rejected")
    .slice(0, 25)
    .map(({ kind, status, description, quote }) => ({
      kind, status,
      description: redact(description.slice(0, 600)).text,
      quote: redact(String(quote ?? "").slice(0, 600)).text,
    }));
  if (!requirements.length && !input.data.notes) {
    return NextResponse.json({ error: "missingBrief" }, { status: 422 });
  }
  try {
    const content = await writeCampaignContent({
      ...input.data,
      notes: redact(input.data.notes).text,
      requirements,
    });
    return NextResponse.json({ content });
  } catch (error) {
    const billing = error instanceof IlmuError && error.isBilling;
    return NextResponse.json({ error: billing ? "billing" : "generation" }, { status: billing ? 402 : 502 });
  }
}
