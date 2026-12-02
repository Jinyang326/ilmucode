/**
 * Browser-side image shrinking before a screenshot is sent for reading.
 * Vercel rejects request bodies over 4.5 MB, so a screenshot is scaled so its
 * longer side is at most maxSide and re-encoded as JPEG. Returns raw base64
 * without the "data:" prefix, ready for ScreenshotBodySchema. Browser only —
 * the scaling itself is tested through fitWithin in screenshot.test.ts.
 */

import { fitWithin } from "./screenshot";

export async function shrinkImage(
  file: File,
  maxSide = 1600,
  quality = 0.8
): Promise<{ mimeType: "image/jpeg"; data: string }> {
  const bitmap = await createImageBitmap(file);
  try {
    const size = fitWithin(bitmap.width, bitmap.height, maxSide);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("this browser cannot process images");
    ctx.drawImage(bitmap, 0, 0, size.width, size.height);
    const dataUrl = canvas.toDataURL("image/jpeg", quality);
    return { mimeType: "image/jpeg", data: dataUrl.slice("data:image/jpeg;base64,".length) };
  } finally {
    bitmap.close();
  }
}
