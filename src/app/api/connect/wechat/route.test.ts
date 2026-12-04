import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/supabase", () => ({ currentUserId: vi.fn() }));
vi.mock("@/lib/providers/wechat", async (importOriginal) => {
  // keep the real isAllowedIlinkHost; only the network call is mocked
  const original = await importOriginal<typeof import("@/lib/providers/wechat")>();
  return { ...original, getBotQrCode: vi.fn() };
});

import { currentUserId } from "@/lib/supabase";
import { getBotQrCode } from "@/lib/providers/wechat";
import { POST } from "./route";

const mockCurrentUserId = vi.mocked(currentUserId);
const mockGetBotQrCode = vi.mocked(getBotQrCode);

beforeEach(() => {
  mockCurrentUserId.mockReset().mockResolvedValue("user-1");
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/connect/wechat", () => {
  it("returns 401 when signed out", async () => {
    mockCurrentUserId.mockResolvedValue(null);
    const res = await POST();
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("Sign in to connect WeChat.");
    expect(mockGetBotQrCode).not.toHaveBeenCalled();
  });

  it("draws a Tencent QR link into a PNG data URL and passes the code through", async () => {
    const link = "https://liteapp.weixin.qq.com/q/abc?qrcode=x&bot_type=3";
    mockGetBotQrCode.mockResolvedValue({ qrcode: "qr-123", qrcode_img_content: link });
    const res = await POST();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { qrcode: string; qrImage: string; qrUrl: string };
    expect(body.qrcode).toBe("qr-123");
    expect(body.qrImage.startsWith("data:image/png;base64,")).toBe(true);
    expect(body.qrUrl).toBe(link);
  });

  it("returns 502 for a non-Tencent QR link, without an image", async () => {
    mockGetBotQrCode.mockResolvedValue({ qrcode: "qr-123", qrcode_img_content: "https://evil.example.com/q/abc" });
    const res = await POST();
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error?: string; qrImage?: string };
    expect(body.error).toBe("WeChat returned an unexpected QR link.");
    expect(body.qrImage).toBeUndefined();
  });

  it("returns 500 when getBotQrCode throws", async () => {
    mockGetBotQrCode.mockRejectedValue(new Error("ilink get_bot_qrcode HTTP 500"));
    const res = await POST();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("ilink get_bot_qrcode HTTP 500");
  });
});
