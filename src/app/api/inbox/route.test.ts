import { describe, it, expect, vi, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("@/lib/supabase", () => ({ currentUserId: vi.fn(async () => "user-1"), supabaseAdmin: vi.fn() }));

import { currentUserId, supabaseAdmin } from "@/lib/supabase";
import { GET } from "./route";

/**
 * GET /api/inbox hides pending consent cards whose connection is not active
 * (disconnected or errored) — from the list and so from the waiting count.
 * All ids are made up.
 */

const mockCurrentUserId = vi.mocked(currentUserId);
const mockSupabaseAdmin = vi.mocked(supabaseAdmin);

type Conn = { id: string; provider: string; status: string };
type Conv = { id: string; connection_id: string; consent: string; last_message_at: string };

/** The one Promise.all the route runs: connections, conversations, items, deals. */
function fakeDb(conns: Conn[], convs: Conv[]) {
  const rows = (table: string): Record<string, unknown>[] => {
    if (table === "connections") return conns;
    if (table === "conversations") return convs;
    if (table === "inbox_items") return [];
    return []; // deals
  };
  const db = {
    from: (table: string) => {
      const filters: [string, unknown][] = [];
      const obj: Record<string, unknown> = {
        select: () => obj,
        eq: (col: string, val: unknown) => (filters.push([col, val]), obj),
        is: (col: string, val: unknown) => (filters.push([col, val]), obj),
        not: (col: string, val: unknown) => (filters.push([col, val]), obj),
        // expireStalePending's delete: no row is old enough in these fixtures
        lt: () => obj,
        delete: () => obj,
        order: () => obj,
        limit: () => obj,
        then: (onOk: (v: unknown) => void) => {
          const list = rows(table).filter((r) =>
            filters.every(([col, val]) => (val === null ? r[col] == null : r[col] === val))
          );
          return Promise.resolve({ data: list, error: null }).then(onOk);
        },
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

describe("GET /api/inbox (pending cards of inactive connections)", () => {
  // connections rows carry what the route's own query filters on (user_id)
  const conn = (id: string, provider: string, status: string): Conn & { user_id: string } => ({
    id,
    provider,
    status,
    user_id: "user-1",
  });
  const activeConn = conn("conn-1", "wechat", "active");
  const revokedConn = conn("conn-2", "wechat", "revoked");
  const errorConn = conn("conn-3", "instagram", "error");
  const conv = (id: string, connection_id: string): Conv & { user_id: string } => ({
    id,
    connection_id,
    consent: "pending",
    last_message_at: new Date().toISOString(),
    user_id: "user-1",
  });

  it("hides pending conversations of a revoked (disconnected) connection", async () => {
    mockSupabaseAdmin.mockReturnValue(fakeDb([activeConn, revokedConn], [conv("k1", "conn-1"), conv("k2", "conn-2")]));
    const res = await GET();
    const body = (await res.json()) as { pending: { id: string }[] };
    expect(body.pending.map((p) => p.id)).toEqual(["k1"]);
  });

  it("hides pending conversations of an errored connection too", async () => {
    mockSupabaseAdmin.mockReturnValue(fakeDb([errorConn], [conv("k3", "conn-3")]));
    const res = await GET();
    const body = (await res.json()) as { pending: { id: string }[] };
    expect(body.pending).toEqual([]);
  });

  it("an active connection's cards still show", async () => {
    mockSupabaseAdmin.mockReturnValue(fakeDb([activeConn], [conv("k1", "conn-1")]));
    const res = await GET();
    const body = (await res.json()) as { pending: { id: string }[] };
    expect(body.pending.map((p) => p.id)).toEqual(["k1"]);
  });
});
