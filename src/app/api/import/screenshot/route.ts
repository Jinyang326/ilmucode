import { NextRequest, NextResponse } from "next/server";
import { currentUserId } from "@/lib/supabase";
import { getIlmuConfig, IlmuError, readScreenshot } from "@/lib/ilmu";
import { cleanTranscript, joinTranscripts, ScreenshotBodySchema } from "@/lib/screenshot";

// eight screenshots are read one after another and each call can take a while, so allow the full Vercel Hobby limit
export const maxDuration = 300;

/**
 * POST /api/import/screenshot — signed-in creators only.
 * Body: { images: [{ mimeType, data }] } (ScreenshotBodySchema).
 * Reads each screenshot with ILMU in order and returns the chat as text lines
 * "Me: ..." / "Client: ..." that the import page puts into the chat box for
 * checking. Screenshots are never stored anywhere — no database, no file, no
 * log of the image data.
 */
export async function POST(req: NextRequest) {
  const userId = await currentUserId();
  if (!userId) {
    return NextResponse.json({ error: "Sign in to import a chat." }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "body must be JSON" }, { status: 400 });
  }
  const parsed = ScreenshotBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "invalid screenshot body" },
      { status: 400 }
    );
  }

  try {
    // one at a time, in order, so the transcript keeps the chat's order
    const parts: string[] = [];
    for (const image of parsed.data.images) {
      const raw = await readScreenshot(getIlmuConfig(), image.data, image.mimeType);
      parts.push(cleanTranscript(raw));
    }
    // overlapping screenshots repeat lines at the seam where two of them meet
    const transcript = joinTranscripts(parts);
    return NextResponse.json({
      transcript,
      lineCount: transcript.split("\n").filter((l) => l.trim()).length,
      screenshotCount: parsed.data.images.length,
    });
  } catch (e) {
    if (e instanceof IlmuError && e.isBilling) {
      return NextResponse.json(
        { error: "The AI quota or credit is used up, so this chat could not be read. Try again later." },
        { status: 503 }
      );
    }
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
