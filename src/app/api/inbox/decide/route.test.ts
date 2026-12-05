import { describe, it, expect, vi, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("@/lib/supabase", () => ({ currentUserId: vi.fn(async () => "user-1"), supabaseAdmin: vi.fn() }));
vi.mock("@/lib/ingest/consent", () => ({ decide: vi.fn() }));
vi.mock("@/lib/providers/instagram", () => ({ loadInstagramHistory: vi.fn() }));
vi.mock("@/lib/providers/kapsoEvents", () => ({ loadWhatsAppHistoryFor: vi.fn() }));

import { currentUserId, supabaseAdmin } from "@/lib/supabase";
import { POST } from "./route";

/**
 * The decide route's disconnection guard: a conversation whose connection is
 * not active answers 409 "Reconnect <App> first." — the history cannot be
 * read until she reconnects. All ids are made up.
 */

const mockCurrentUserId = vi.mocked(currentUserId);
const mockSupabaseAdmin = vi.mocked(supabaseAdmin);

const req = (body: unknown) =>
  ({ json: () => Promise.resolve(body) }) as never;

/** conversations single + the connection's status, one per connection. */
function fakeDb(connection: { id: string; status: string; provider: string } | null) {
  const db = {
    from: (table: string) => {
      const filters: [string, unknown][] = [];
      const obj: Record<string, unknown> = {
        select: (fields: string) => {
          void fields;
          return obj;
        },
        eq: (col: string, val: unknown) => (filters.push([col, val]), obj),
        maybeSingle: () => ({
          then: (onOk: (v: unknown) => void) =>
            Promise.resolve({
              data:
                table === "conversations"
                  ? { id: "conv-1", user_id: "user-1", connection_id: "conn-1", external_id: "60123456789", provider_conversation_id: "k-1" }
                  : connection
                    ? { id: "conn-1", user_id: "user-1", provider: connection.provider, external_account_id: "ext-1", token_encrypted: null, status: connection.status }
                    : null,
              error: null,
            }).then(onOk),
        }),
      };
      return obj;
    },
  };
  return db as unknown as SupabaseClient;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockCurrentUserId.mockResolvedValue("user-1");
});

describe("POST /api/inbox/decide (disconnection guard)", () => {
  it("409 \"Reconnect WeChat first.\" when the conversation's connection is revoked (app name, not the provider key)", async () => {
    mockSupabaseAdmin.mockReturnValue(fakeDb({ id: "conn-1", status: "revoked", provider: "wechat" }));
    const res = await POST(req({ conversationId: "conv-1", decision: "no" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Reconnect WeChat first." });
  });

  it("409 for an errored connection too, naming WhatsApp Business in full", async () => {
    mockSupabaseAdmin.mockReturnValue(fakeDb({ id: "conn-1", status: "error", provider: "whatsapp_business" }));
    const res = await POST(req({ conversationId: "conv-1", decision: "yes" }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Reconnect WhatsApp Business first." });
  });
});
