import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/supabase", () => ({ currentUserId: vi.fn(), supabaseAdmin: vi.fn() }));

import { currentUserId, supabaseAdmin } from "@/lib/supabase";
import { GET } from "./route";

const mockCurrentUserId = vi.mocked(currentUserId);
const mockSupabaseAdmin = vi.mocked(supabaseAdmin);

function statusRequest(params: Record<string, string>): NextRequest {
  const url = new URL("https://example.test/api/connect/wechat/status");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return new NextRequest(url);
}

beforeEach(() => {
  mockCurrentUserId.mockReset().mockResolvedValue("user-1");
  mockSupabaseAdmin.mockReset().mockReturnValue({} as never);
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("GET /api/connect/wechat/status", () => {
  it("returns 401 when signed out", async () => {
    mockCurrentUserId.mockResolvedValue(null);
    const res = await GET(statusRequest({ qrcode: "qr-1" }));
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("Sign in to connect WeChat.");
  });

  it("accepts Tencent's overseas IDC host (no more 'host is not allowed')", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ status: "wait" }))));
    const res = await GET(statusRequest({ qrcode: "qr-1", host: "https://ilinkai.wechat.com" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "wait" });
    // the poll went to the IDC, not the default host
    const called = new URL(String((vi.mocked(fetch) as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][0]));
    expect(called.host).toBe("ilinkai.wechat.com");
  });

  it("still rejects a host that is not a Tencent domain", async () => {
    const res = await GET(statusRequest({ qrcode: "qr-1", host: "https://evil.example.test" }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("host is not allowed");
  });
});
