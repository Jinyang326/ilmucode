import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/supabase", () => ({ currentUserId: vi.fn(), supabaseAdmin: vi.fn() }));
vi.mock("@/lib/ilmu", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/ilmu")>();
  return { ...original, getIlmuConfig: vi.fn(), readScreenshot: vi.fn() };
});

import { currentUserId, supabaseAdmin } from "@/lib/supabase";
import { getIlmuConfig, readScreenshot, IlmuError } from "@/lib/ilmu";
import { POST } from "./route";

const mockCurrentUserId = vi.mocked(currentUserId);
const mockGetIlmuConfig = vi.mocked(getIlmuConfig);
const mockReadScreenshot = vi.mocked(readScreenshot);

function req(body: string | null) {
  return { json: body === null ? () => Promise.reject(new Error("not JSON")) : () => Promise.resolve(JSON.parse(body)) };
}

const cfg = { apiKey: "test-key", baseUrl: "https://example.invalid/v1" };
const image = (data: string) => ({ mimeType: "image/jpeg", data });

beforeEach(() => {
  mockCurrentUserId.mockReset().mockResolvedValue("user-1");
  mockGetIlmuConfig.mockReset().mockReturnValue(cfg);
  mockReadScreenshot.mockReset().mockResolvedValue("Client: hello");
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/import/screenshot", () => {
  it("returns 401 when signed out", async () => {
    mockCurrentUserId.mockResolvedValue(null);
    const res = await POST(req('{"images":[{"mimeType":"image/jpeg","data":"QUJD"}]}') as never);
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("Sign in to import a chat.");
    expect(mockReadScreenshot).not.toHaveBeenCalled();
  });

  it("returns 400 when the body is not JSON", async () => {
    const res = await POST(req(null) as never);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("body must be JSON");
  });

  it("returns 400 when there are no images", async () => {
    const res = await POST(req('{"images":[]}') as never);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBeTruthy();
  });

  it("returns 400 when there are too many images", async () => {
    const images = Array.from({ length: 9 }, () => image("QUJD"));
    const res = await POST(req(JSON.stringify({ images })) as never);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBeTruthy();
  });

  it("returns 400 for a bad mime type", async () => {
    const res = await POST(req('{"images":[{"mimeType":"image/gif","data":"QUJD"}]}') as never);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBeTruthy();
  });

  it("reads two images in order and returns the cleaned, joined transcript", async () => {
    mockReadScreenshot
      .mockResolvedValueOnce("```\nCLIENT : RM500 for one video\n\nok deal\n```")
      .mockResolvedValueOnce("ME: ok deal");
    const res = await POST(req(JSON.stringify({ images: [image("QUJD"), image("REJD")] })) as never);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { transcript: string; lineCount: number; screenshotCount: number };
    expect(mockReadScreenshot).toHaveBeenCalledTimes(2);
    expect(mockReadScreenshot.mock.calls[0]).toEqual([cfg, "QUJD", "image/jpeg"]);
    expect(mockReadScreenshot.mock.calls[1]).toEqual([cfg, "REJD", "image/jpeg"]);
    expect(body.transcript).toBe("Client: RM500 for one video ok deal\nMe: ok deal");
    expect(body.lineCount).toBe(2);
    expect(body.screenshotCount).toBe(2);
  });

  it("returns 503 for a billing error, without a second model try", async () => {
    mockReadScreenshot.mockRejectedValue(new IlmuError("ILMU billing", 402, "billing.credit_exhausted"));
    const res = await POST(req(JSON.stringify({ images: [image("QUJD")] })) as never);
    expect(res.status).toBe(503);
    expect((await res.json()).error).toContain("quota or credit is used up");
  });

  it("returns 500 for any other error", async () => {
    mockReadScreenshot.mockRejectedValue(new Error("screenshot reading failed"));
    const res = await POST(req(JSON.stringify({ images: [image("QUJD")] })) as never);
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("screenshot reading failed");
  });

  it("never creates a database client", async () => {
    await POST(req(JSON.stringify({ images: [image("QUJD")] })) as never);
    await POST(req(null) as never);
    await POST(req('{"images":[]}') as never);
    expect(supabaseAdmin).not.toHaveBeenCalled();
  });
});
