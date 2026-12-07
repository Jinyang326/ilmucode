/**
 * Screenshot import helpers, pure so they work in node and the browser.
 * Xiaohongshu has no chat export, so the creator uploads screenshots; these
 * limits keep the whole request under the 4.5 MB Vercel body limit (base64
 * is about 4/3 of the image bytes). The images themselves are never stored.
 */

import { z } from "zod";

export const MAX_SCREENSHOTS = 8;
export const MAX_TOTAL_BASE64 = 4_000_000;

export const ScreenshotBodySchema = z
  .object({
    images: z
      .array(
        z
          .object({
            mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
            data: z.string().min(1).refine((d) => !d.startsWith("data:"), {
              message: "data must be raw base64 without a 'data:' prefix",
            }),
          })
          .strict()
      )
      .min(1, { message: "Choose image files (PNG or JPG)." })
      .max(MAX_SCREENSHOTS),
  })
  .strict()
  .refine((body) => body.images.reduce((sum, img) => sum + img.data.length, 0) <= MAX_TOTAL_BASE64, {
    message: `the screenshots together are too large; send fewer at once (over ${MAX_TOTAL_BASE64} base64 characters)`,
  });

export type ScreenshotBody = z.infer<typeof ScreenshotBodySchema>;

/**
 * Normalise what the model wrote into lines the plain-text parser reads:
 * strip code fences, drop blank lines, rewrite "ME :" / "client:" labels to
 * exactly "Me: " / "Client: ", and join a line without a label onto the one
 * before it (a first line without a label becomes a Client line).
 */
export function cleanTranscript(raw: string): string {
  const lines = raw.replace(/\r/g, "").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    const text = line.trim();
    if (!text || /^```/.test(text)) continue;
    const m = text.match(/^(me|client)\s*:\s*(.*)$/i);
    if (m) {
      out.push(`${m[1].toLowerCase() === "me" ? "Me" : "Client"}: ${m[2]}`);
    } else if (out.length > 0) {
      // a continuation of the previous message, as the model split one bubble over lines
      out[out.length - 1] += ` ${text}`;
    } else {
      out.push(`Client: ${text}`);
    }
  }
  return out.join("\n");
}

/** The largest k up to 10 such that part's first k lines equal the last k lines of out, or 0. */
function seamOverlap(out: string[], part: string[]): number {
  const max = Math.min(10, out.length, part.length);
  for (let k = max; k > 0; k--) {
    const tail = out.slice(out.length - k);
    if (tail.every((line, i) => line === part[i])) return k;
  }
  return 0;
}

/**
 * Join cleaned transcripts in order. People scroll and take overlapping
 * screenshots, so the same lines repeat where two screenshots meet: before
 * adding each part, its first k lines are dropped when they are exactly equal
 * to the last k lines so far (largest such k, up to 10).
 */
export function joinTranscripts(parts: string[]): string {
  const out: string[] = [];
  for (const part of parts) {
    const lines = part ? part.split("\n") : [];
    const drop = seamOverlap(out, lines);
    out.push(...lines.slice(drop));
  }
  return out.join("\n");
}

/**
 * Scale down so the longer side is at most maxSide, keeping the aspect ratio.
 * Never scales up; rounds to whole pixels.
 */
export function fitWithin(
  width: number,
  height: number,
  maxSide: number
): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxSide) return { width, height };
  const scale = maxSide / longest;
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

type Line = { sender: "creator" | "client"; body: string };

function lineKey(m: Line): string {
  return `${m.sender}|${m.body.toLowerCase().replace(/\s+/g, " ").trim()}`;
}

/**
 * Only the part of a new screenshot transcript that is not in the campaign
 * yet. Screenshots usually overlap what was saved before, so everything up to
 * the LAST incoming line that matches one of the campaign's recent messages
 * (same sender, same text) is treated as already saved, and only the lines
 * after it are new. No match at all: every line is new. Compare masked text
 * with masked text.
 */
export function newLinesAfterOverlap<T extends Line>(existing: Line[], incoming: T[], window = 40): T[] {
  const recent = new Set(existing.slice(-window).map(lineKey));
  let lastSeen = -1;
  incoming.forEach((m, i) => {
    if (recent.has(lineKey(m))) lastSeen = i;
  });
  return incoming.slice(lastSeen + 1);
}
