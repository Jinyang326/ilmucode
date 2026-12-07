import { describe, it, expect } from "vitest";
import {
  MAX_SCREENSHOTS,
  MAX_TOTAL_BASE64,
  ScreenshotBodySchema,
  newLinesAfterOverlap,
  cleanTranscript,
  fitWithin,
  joinTranscripts,
} from "./screenshot";

function img(data = "QUJD", mimeType = "image/jpeg") {
  return { mimeType, data };
}

describe("ScreenshotBodySchema", () => {
  it("accepts one image", () => {
    expect(ScreenshotBodySchema.safeParse({ images: [img()] }).success).toBe(true);
  });

  it("accepts eight images", () => {
    expect(ScreenshotBodySchema.safeParse({ images: Array.from({ length: MAX_SCREENSHOTS }, () => img()) }).success).toBe(true);
  });

  it("rejects no images", () => {
    expect(ScreenshotBodySchema.safeParse({ images: [] }).success).toBe(false);
  });

  it("an empty images list says to choose image files", () => {
    const parsed = ScreenshotBodySchema.safeParse({ images: [] });
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues[0].message).toBe("Choose image files (PNG or JPG).");
  });

  it("rejects nine images", () => {
    expect(
      ScreenshotBodySchema.safeParse({ images: Array.from({ length: MAX_SCREENSHOTS + 1 }, () => img()) }).success
    ).toBe(false);
  });

  it("rejects a bad mime type", () => {
    expect(ScreenshotBodySchema.safeParse({ images: [img("QUJD", "image/gif")] }).success).toBe(false);
  });

  it("rejects empty data", () => {
    expect(ScreenshotBodySchema.safeParse({ images: [img("")] }).success).toBe(false);
  });

  it("rejects unknown keys", () => {
    expect(ScreenshotBodySchema.safeParse({ images: [img()], extra: true }).success).toBe(false);
    expect(ScreenshotBodySchema.safeParse({ images: [{ ...img(), name: "chat.png" }] }).success).toBe(false);
  });

  it("rejects a total over MAX_TOTAL_BASE64", () => {
    const images = Array.from({ length: MAX_SCREENSHOTS }, () => img("a".repeat(600_000)));
    expect(images.reduce((sum, i) => sum + i.data.length, 0)).toBeGreaterThan(MAX_TOTAL_BASE64);
    const parsed = ScreenshotBodySchema.safeParse({ images });
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues[0].message).toContain("too large");
  });
});

describe("cleanTranscript", () => {
  it("normalises 'ME :', 'client:' and 'Client :'", () => {
    expect(cleanTranscript("ME :  ok can\nclient: RM500\nClient : deal")).toBe(
      "Me: ok can\nClient: RM500\nClient: deal"
    );
  });

  it("joins a continuation line onto the previous one", () => {
    expect(cleanTranscript("Client: can you do\na Douyin video too?")).toBe(
      "Client: can you do a Douyin video too?"
    );
  });

  it("drops blank lines and code fences", () => {
    expect(cleanTranscript("```\nClient: hello\n\nMe: ok\n```")).toBe("Client: hello\nMe: ok");
    expect(cleanTranscript("```text\nClient: hello\nMe: ok\n```")).toBe("Client: hello\nMe: ok");
  });

  it("turns a first line without a label into a Client line", () => {
    expect(cleanTranscript("hello there\nMe: hi")).toBe("Client: hello there\nMe: hi");
  });

  it("keeps Chinese and Malay text unchanged", () => {
    const raw = "Me: boleh, RM500 untuk satu video\nClient: 可以，谢谢！";
    expect(cleanTranscript(raw)).toBe(raw);
  });
});

describe("joinTranscripts", () => {
  it("joins parts with a newline when there is no overlap", () => {
    expect(joinTranscripts(["Client: hello", "Me: hi\nClient: ok"])).toBe("Client: hello\nMe: hi\nClient: ok");
  });

  it("drops a 2-line overlap where two screenshots meet", () => {
    const first = "Client: can you do a video?\nMe: yes, RM500";
    const second = "Client: can you do a video?\nMe: yes, RM500\nClient: deal";
    expect(joinTranscripts([first, second])).toBe("Client: can you do a video?\nMe: yes, RM500\nClient: deal");
  });

  it("drops a single repeated line at the seam only when it matches exactly", () => {
    expect(joinTranscripts(["Me: ok", "Me: ok\nClient: thanks"])).toBe("Me: ok\nClient: thanks");
    // same sender and words, different side, is not a repeat
    expect(joinTranscripts(["Me: ok", "Client: ok\nClient: thanks"])).toBe("Me: ok\nClient: ok\nClient: thanks");
  });

  it("joins three parts, dropping each seam's overlap", () => {
    const p1 = "Client: hello\nMe: hi";
    const p2 = "Client: hello\nMe: hi\nMe: how much?";
    const p3 = "Me: how much?\nClient: RM500";
    expect(joinTranscripts([p1, p2, p3])).toBe("Client: hello\nMe: hi\nMe: how much?\nClient: RM500");
  });
});

describe("fitWithin", () => {
  it("scales a landscape image down", () => {
    expect(fitWithin(3200, 1600, 1600)).toEqual({ width: 1600, height: 800 });
  });

  it("scales a portrait image down", () => {
    expect(fitWithin(1200, 3600, 1600)).toEqual({ width: 533, height: 1600 });
  });

  it("scales a square image down", () => {
    expect(fitWithin(2000, 2000, 1600)).toEqual({ width: 1600, height: 1600 });
  });

  it("does not scale an already-small image up", () => {
    expect(fitWithin(800, 600, 1600)).toEqual({ width: 800, height: 600 });
  });

  it("rounds to whole pixels", () => {
    // 1333 x 3200 at scale 0.5 is 666.5 x 1600
    expect(fitWithin(1333, 3200, 1600)).toEqual({ width: 667, height: 1600 });
  });
});

describe("newLinesAfterOverlap", () => {
  const saved = [
    { sender: "client" as const, body: "Hi, one video for RM500?" },
    { sender: "creator" as const, body: "ok can" },
  ];

  it("keeps only the lines after the overlap with what is saved", () => {
    const shot = [
      { sender: "creator" as const, body: "OK  can" },
      { sender: "client" as const, body: "Can add one story?" },
      { sender: "creator" as const, body: "RM150 for that" },
    ];
    expect(newLinesAfterOverlap(saved, shot).map((m) => m.body)).toEqual(["Can add one story?", "RM150 for that"]);
  });

  it("everything is new when nothing overlaps", () => {
    const shot = [{ sender: "client" as const, body: "Deadline Friday" }];
    expect(newLinesAfterOverlap(saved, shot)).toHaveLength(1);
  });

  it("nothing is new when the screenshot is all old", () => {
    expect(newLinesAfterOverlap(saved, saved)).toHaveLength(0);
  });

  it("the same words from the other side are not a match", () => {
    const shot = [{ sender: "client" as const, body: "ok can" }];
    expect(newLinesAfterOverlap(saved, shot)).toHaveLength(1);
  });
});
