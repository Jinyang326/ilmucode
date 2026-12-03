import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { upsertConversation, decide, NotFoundError, AlreadyDecidedError } from "./consent";

/**
 * A fake Supabase client with in-memory conversations and connections tables
 * plus recorded deals inserts. All values are made up.
 */
function fakeDb(opts: {
  conversations?: Record<string, unknown>[];
  connections?: Record<string, unknown>[];
  /** campaigns she already has (for a yes into an existing one) */
  deals?: Record<string, unknown>[];
  /** when true, the conditional link update matches no row (double-yes race) */
  raceLink?: boolean;
}) {
  const conversations = opts.conversations ?? [];
  const connections = opts.connections ?? [];
  const insertedDeals: Record<string, unknown>[] = [];
  const deletedDeals: unknown[] = [];

  const db = {
    from: (table: string) => {
      const filters: [string, unknown][] = [];
      const obj: Record<string, unknown> = {
        eq: vi.fn((col: string, val: unknown) => {
          filters.push([col, val]);
          return obj;
        }),
        is: vi.fn((col: string, val: unknown) => {
          filters.push([col, val]);
          return obj;
        }),
        delete: vi.fn(() => {
          // applied when the builder is awaited, so .eq filters are in place
          pendingDelete = table;
          return obj;
        }),
        single: vi.fn(() => obj),
        maybeSingle: vi.fn(() => obj),
        upsert: vi.fn((row: Record<string, unknown>) => {
          const key = `${row.connection_id}|${row.external_id}`;
          const existing = conversations.find((c) => `${c.connection_id}|${c.external_id}` === key);
          if (existing) {
            // a decided conversation keeps consent and deal_id; a pending one
            // takes the refresh (as the real upsert does)
            if (existing.consent === "no" || existing.consent === "yes") {
              const keep = { consent: existing.consent, deal_id: existing.deal_id };
              Object.assign(existing, row, keep);
            } else {
              Object.assign(existing, row);
            }
            pending = { data: [existing] };
            return obj;
          }
          const created = { id: `conv-${conversations.length + 1}`, ...row };
          conversations.push(created);
          pending = { data: [created] };
          return obj;
        }),
        insert: vi.fn((row: Record<string, unknown>) => {
          if (table === "deals") {
            const withId = { id: `deal-${insertedDeals.length + 1}`, ...row };
            insertedDeals.push(withId);
            pending = { data: [withId] };
          } else {
            pending = { data: [{ id: `row-${Date.now()}`, ...row }] };
          }
          return obj;
        }),
        update: vi.fn((patch: Record<string, unknown>) => {
          // applied when the builder is awaited (filters then in place);
          // an update clears any insert/upsert result pending on this builder
          pendingUpdate = { table, patch };
          pending = null;
          return obj;
        }),
      };
      const apply = (t: string): Record<string, unknown> | null => {
        if (t === "conversations") {
          let rows = conversations;
          for (const [col, val] of filters) {
            // is(deal_id, null) matches both null and unset (the column default)
            rows = val === null ? rows.filter((r) => r[col] == null) : rows.filter((r) => r[col] === val);
          }
          return rows[0] ?? null;
        }
        if (t === "deals") {
          let rows = opts.deals ?? [];
          for (const [col, val] of filters) rows = rows.filter((r) => r[col] === val);
          return rows[0] ?? null;
        }
        if (t === "connections") {
          let rows = connections;
          for (const [col, val] of filters) rows = rows.filter((r) => r[col] === val);
          return rows[0] ?? null;
        }
        return null;
      };
      // what awaiting this builder returns: an explicit pending result set by
      // upsert/insert, otherwise the current select with filters applied; an
      // update is applied at await time, so .eq filters are in place
      let pending: { data: unknown } | null = null;
      let pendingUpdate: { table: string; patch: Record<string, unknown> } | null = null;
      let pendingUpdateLink = false;
      let linkRows: Record<string, unknown>[] = [];
      let pendingDelete: string | null = null;
      let unwrap = false;
      const applyUpdate = (u: { table: string; patch: Record<string, unknown> }) => {
        const idFilter = filters.find(([c]) => c === "id");
        if (u.table === "conversations" && idFilter) {
          // the conditional link update: it matches only rows whose deal_id
          // is still null; the race simulation says it doesn't, and the
          // winner linked its own deal there instead
          const nullFilter = filters.find(([c]) => c === "deal_id");
          if (nullFilter && opts.raceLink) {
            const row = conversations.find((c) => c.id === idFilter[1]);
            if (row) row.deal_id = "deal-winner";
            return;
          }
          const row = conversations.find((c) => c.id === idFilter[1]);
          if (row) Object.assign(row, u.patch);
        }
      };
      obj.select = vi.fn(() => obj);
      obj.not = vi.fn(() => obj);
      obj.order = vi.fn(() => obj);
      obj.limit = vi.fn(() => obj);
      // single()/maybeSingle() unwrap the row; a plain await returns the array
      obj.single = vi.fn(() => ((unwrap = true), obj));
      obj.maybeSingle = vi.fn(() => ((unwrap = true), obj));
      obj.then = (onOk: (v: unknown) => void) => {
        if (pendingDelete === "deals") {
          const idFilter = filters.find(([c]) => c === "id");
          if (idFilter) {
            const row = insertedDeals.find((d) => d.id === idFilter[1]);
            if (row) deletedDeals.push(row);
          }
          pendingDelete = null;
        }
        if (pendingUpdate) {
          // a link update's .select returns the rows matched BEFORE the patch
          // applied, captured here with the filters now in place
          if (pendingUpdate.table === "conversations" && "deal_id" in pendingUpdate.patch) {
            const idFilter = filters.find(([c]) => c === "id");
            const nullFilter = filters.find(([c]) => c === "deal_id");
            const matched =
              idFilter && nullFilter && !opts.raceLink
                ? conversations.filter((c) => c.id === idFilter[1] && c.deal_id == null)
                : [];
            linkRows = matched.map((c) => ({ id: c.id }));
            pendingUpdateLink = true;
          }
          applyUpdate(pendingUpdate);
          pendingUpdate = null;
        }
        let rows = pending ? pending.data : apply(table);
        // the conditional link update's .select returns the pre-patch matches
        if (pendingUpdateLink) {
          rows = linkRows;
          pendingUpdateLink = false;
        }
        const data = unwrap ? (Array.isArray(rows) ? rows[0] ?? null : rows) : rows;
        return Promise.resolve({ data, error: null }).then(onOk);
      };
      return obj;
    },
  };
  return { db, conversations, insertedDeals, deletedDeals };
}

beforeEach(() => {
  vi.stubEnv("ILMU_API_KEY", "made-up");
  // an OpenAI-shaped reply with no terms, so extraction succeeds without work
  vi.stubGlobal("fetch", vi.fn(async () => new Response('{"choices":[{"message":{"content":"{\\"terms\\":[]}"}}]}', { status: 200 })));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("upsertConversation", () => {
  it("creates a pending conversation once per (connection_id, external_id)", async () => {
    const { db, conversations } = fakeDb({});
    const id1 = await upsertConversation(db as never, {
      userId: "user-1",
      connectionId: "conn-1",
      externalId: "ext-9",
      peerName: "Brand Person",
      lastMessageAt: new Date(Date.UTC(2026, 11, 1)),
    });
    const id2 = await upsertConversation(db as never, {
      userId: "user-1",
      connectionId: "conn-1",
      externalId: "ext-9",
      peerName: "Brand Person Renamed",
      lastMessageAt: new Date(Date.UTC(2026, 11, 2)),
    });
    expect(id2).toBe(id1);
    expect(conversations).toHaveLength(1);
    expect(conversations[0].consent).toBeUndefined(); // the column default sets 'pending' in the real db
    expect(conversations[0].peer_name).toBe("Brand Person Renamed");
  });

  it("never resets a decided conversation's consent or deal link", async () => {
    const { db, conversations } = fakeDb({});
    await upsertConversation(db as never, {
      userId: "user-1",
      connectionId: "conn-1",
      externalId: "ext-1",
    });
    conversations[0].consent = "no";
    await upsertConversation(db as never, {
      userId: "user-1",
      connectionId: "conn-1",
      externalId: "ext-1",
      peerName: "Refreshed Name",
      lastMessageAt: new Date(Date.UTC(2026, 11, 3)),
    });
    // the decision stays 'no' and the conversation stays unlinked
    expect(conversations[0].consent).toBe("no");
    expect(conversations[0].deal_id).toBeUndefined();
  });
});

describe("decide", () => {
  const pendingConv = (overrides: Record<string, unknown> = {}) => ({
    id: "conv-1",
    user_id: "user-1",
    connection_id: "conn-ig",
    external_id: "ext-1",
    consent: "pending",
    ...overrides,
  });

  it("no: marks the conversation and does nothing else", async () => {
    const { db, insertedDeals } = fakeDb({ conversations: [pendingConv()] });
    const loadHistory = vi.fn();
    const r = await decide(db as never, "user-1", "conv-1", "no", { loadHistory });
    expect(r).toEqual({ added: 0 });
    expect(insertedDeals).toHaveLength(0);
    expect(loadHistory).not.toHaveBeenCalled();
  });

  it("yes: creates the deal, links it and appends the loaded history", async () => {
    const { db, conversations, insertedDeals } = fakeDb({
      conversations: [pendingConv({ peer_name: "Brand Person", peer_handle: "brandperson" })],
      connections: [{ id: "conn-ig", provider: "instagram" }],
    });
    const loadHistory = vi.fn(async () => [
      { externalId: "m-1", sender: "client" as const, sentAt: new Date(), body: "RM500 for a video" },
    ]);
    const r = await decide(db as never, "user-1", "conv-1", "yes", { loadHistory });
    expect(loadHistory).toHaveBeenCalledTimes(1);
    expect(insertedDeals[0]).toMatchObject({ owner_id: "user-1", client_name: "Brand Person", app_source: "instagram" });
    expect(conversations[0].consent).toBe("yes");
    expect(typeof conversations[0].deal_id).toBe("string");
    expect(typeof r.dealId).toBe("string");
  });

  it("yes: falls back to the handle when there is no name; whatsapp_business maps to whatsapp", async () => {
    const { db, insertedDeals } = fakeDb({
      conversations: [pendingConv({ user_id: "user-2", connection_id: "conn-wa", peer_handle: "wa_handle", peer_name: null })],
      connections: [{ id: "conn-wa", provider: "whatsapp_business" }],
    });
    await decide(db as never, "user-2", "conv-1", "yes", { loadHistory: async () => [] });
    expect(insertedDeals[0]).toMatchObject({ client_name: "wa_handle", app_source: "whatsapp" });
  });

  it("a second Yes racing the first deletes its extra deal and uses the linked one", async () => {
    // the initial read sees no deal linked; the conditional link update then
    // matches no row because the first request linked one in between
    const { db, conversations, insertedDeals, deletedDeals } = fakeDb({
      raceLink: true,
      conversations: [pendingConv({ peer_name: "Brand Person" })],
      connections: [{ id: "conn-ig", provider: "instagram" }],
    });
    const r = await decide(db as never, "user-1", "conv-1", "yes", { loadHistory: async () => [] });
    // the race loser's deal was deleted, and the winner's deal is the answer
    expect(deletedDeals).toHaveLength(1);
    expect(insertedDeals).toHaveLength(1); // the loser's own insert
    expect(r.dealId).toBe("deal-winner"); // re-read after the failed link
    expect(conversations[0].deal_id).toBe("deal-winner"); // the loser did not overwrite the winner
  });

  it("a failed Yes resets the conversation to pending, keeps the deal link, and rethrows", async () => {
    const { db, conversations } = fakeDb({
      conversations: [pendingConv({ peer_name: "Brand Person" })],
      connections: [{ id: "conn-ig", provider: "instagram" }],
    });
    const err = await decide(db as never, "user-1", "conv-1", "yes", {
      loadHistory: async () => {
        throw new Error("graph is down");
      },
    }).catch((e) => e);
    expect((err as Error).message).toBe("graph is down");
    // the card shows again, and the deal link is kept for the retry
    expect(conversations[0].consent).toBe("pending");
    expect(typeof conversations[0].deal_id).toBe("string");
  });

  it("a second Yes after a failed one reuses the linked deal", async () => {
    const { db, conversations, insertedDeals } = fakeDb({
      conversations: [pendingConv({ peer_name: "Brand Person" })],
      connections: [{ id: "conn-ig", provider: "instagram" }],
    });
    // first Yes fails during the history load
    await decide(db as never, "user-1", "conv-1", "yes", {
      loadHistory: async () => {
        throw new Error("graph is down");
      },
    }).catch(() => {});
    expect(insertedDeals).toHaveLength(1); // one deal was created and linked
    const linkedDealId = conversations[0].deal_id;
    // retry: the existing-deal branch runs, no second deal
    const r = await decide(db as never, "user-1", "conv-1", "yes", {
      loadHistory: async () => [],
    });
    expect(insertedDeals).toHaveLength(1);
    expect(r.dealId).toBe(linkedDealId);
    expect(conversations[0].consent).toBe("yes");
  });

  it("a Yes whose appendToDeal fails also resets to pending and rethrows", async () => {
    const { db, conversations } = fakeDb({
      conversations: [pendingConv({ peer_name: "Brand Person" })],
      connections: [{ id: "conn-ig", provider: "instagram" }],
    });
    // ILMU fails on both models → appendToDeal rejects
    vi.stubGlobal("fetch", vi.fn(async () => new Response("error", { status: 500 })));
    const err = await decide(db as never, "user-1", "conv-1", "yes", {
      loadHistory: async () => [{ externalId: "m-1", sender: "client" as const, sentAt: new Date(), body: "hi" }],
    }).catch((e) => e);
    expect((err as Error).message).toContain("extraction failed");
    expect(conversations[0].consent).toBe("pending");
    expect(typeof conversations[0].deal_id).toBe("string");
  });

  it("yes into an existing campaign of hers: no new deal, the chat joins it", async () => {
    const { db, conversations, insertedDeals } = fakeDb({
      conversations: [pendingConv({ peer_name: "Brand Person" })],
      connections: [{ id: "conn-ig", provider: "instagram" }],
      deals: [{ id: "deal-mine", owner_id: "user-1" }],
    });
    const r = await decide(db as never, "user-1", "conv-1", "yes", {
      loadHistory: async () => [],
      existingDealId: "deal-mine",
    });
    expect(insertedDeals).toHaveLength(0);
    expect(r.dealId).toBe("deal-mine");
    expect(conversations[0]).toMatchObject({ consent: "yes", deal_id: "deal-mine" });
  });

  it("yes into someone else's campaign is refused and nothing changes", async () => {
    const { db, conversations, insertedDeals } = fakeDb({
      conversations: [pendingConv()],
      connections: [{ id: "conn-ig", provider: "instagram" }],
      deals: [{ id: "deal-theirs", owner_id: "user-2" }],
    });
    const loadHistory = vi.fn();
    const err = await decide(db as never, "user-1", "conv-1", "yes", { loadHistory, existingDealId: "deal-theirs" }).catch((e) => e);
    expect(err).toBeInstanceOf(NotFoundError);
    expect(loadHistory).not.toHaveBeenCalled();
    expect(insertedDeals).toHaveLength(0);
    expect(conversations[0].consent).toBe("pending");
  });

  it("yes into a new campaign uses the name she typed", async () => {
    const { db, insertedDeals } = fakeDb({
      conversations: [pendingConv({ peer_name: "Brand Person" })],
      connections: [{ id: "conn-ig", provider: "instagram" }],
    });
    await decide(db as never, "user-1", "conv-1", "yes", { loadHistory: async () => [], newDealName: "  Glow Serum launch " });
    expect(insertedDeals[0]).toMatchObject({ client_name: "Glow Serum launch", app_source: "instagram" });
  });

  it("asks each person once: an answered conversation cannot be decided again", async () => {
    for (const answered of ["yes", "no"] as const) {
      const { db, insertedDeals } = fakeDb({
        conversations: [pendingConv({ consent: answered, deal_id: answered === "yes" ? "deal-1" : null })],
        connections: [{ id: "conn-ig", provider: "instagram" }],
      });
      const loadHistory = vi.fn();
      const err = await decide(db as never, "user-1", "conv-1", "yes", { loadHistory }).catch((e) => e);
      expect(err).toBeInstanceOf(AlreadyDecidedError);
      expect(loadHistory).not.toHaveBeenCalled();
      expect(insertedDeals).toHaveLength(0);
    }
  });

  it("404s for a conversation of another user", async () => {
    const { db } = fakeDb({ conversations: [pendingConv()] });
    const loadHistory = vi.fn();
    const err = await decide(db as never, "user-2", "conv-1", "yes", { loadHistory }).catch((e) => e);
    expect(err).toBeInstanceOf(NotFoundError);
    expect(loadHistory).not.toHaveBeenCalled();
  });
});
