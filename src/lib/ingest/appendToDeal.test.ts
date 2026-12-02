import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { appendToDeal, type AppendMessage } from "./appendToDeal";

/**
 * A fake Supabase client: table(name) records inserts and serves a canned
 * select. Only the calls appendToDeal makes are implemented, with made-up
 * values everywhere.
 */
function fakeDb(opts: {
  existingExternalIds?: string[];
  earlier?: { sender: "creator" | "client"; body: string }[];
}) {
  const inserted: Record<string, Record<string, unknown>[]> = {};
  // the first messages select returns the stored external ids, the second the
  // context messages — counted across from() calls
  let messagesSelects = 0;
  function builder(table: string): unknown {
    let data: unknown = null;
    let lastLimit = Infinity;
    const obj = {
      select: vi.fn(() => {
        if (table === "messages") {
          messagesSelects += 1;
          data =
            messagesSelects === 1
              ? (opts.existingExternalIds ?? []).map((external_id) => ({ external_id }))
              : opts.earlier ?? [];
        }
        return obj;
      }),
      eq: vi.fn(() => obj),
      not: vi.fn(() => obj),
      order: vi.fn((_col: string, o: { ascending?: boolean }) => {
        // supabase returns the select data in the requested order
        if (o?.ascending === false && Array.isArray(data)) data = [...data].reverse();
        return obj;
      }),
      limit: vi.fn((n: number) => {
        lastLimit = n;
        return obj;
      }),
      update: vi.fn(() => obj),
      insert: vi.fn(async (rows: Record<string, unknown>[]) => {
        inserted[table] = [...(inserted[table] ?? []), ...rows];
        return { data: null, error: null };
      }),
      // awaiting the builder resolves the pending select (limit applied)
      then: (resolve: (v: unknown) => void, reject: (v: unknown) => void) =>
        Promise.resolve({ data: (data as unknown[] | null)?.slice(0, lastLimit) ?? data, error: null }).then(
          resolve,
          reject
        ),
    };
    return obj;
  }
  const db = { from: vi.fn((table: string) => builder(table)) };
  return { db, inserted };
}

// the mocked ILMU: one call, the reply decides what the model "found"
function mockIlmu(reply: string) {
  return vi.fn(async (...args: unknown[]) => {
    const body = JSON.parse((args[1] as RequestInit).body as string) as { messages: { content: string }[] };
    sentThread = body.messages[1].content as string;
    return new Response(JSON.stringify({ choices: [{ message: { content: reply } }] }), { status: 200 });
  });
}

let sentThread = "";

const termsReply = (sourceMessageIndex: number, quote: string) =>
  JSON.stringify({
    terms: [{ kind: "deliverable", description: "a video", quote, status: "proposed", amount: null, sourceMessageIndex }],
  });

beforeEach(() => {
  vi.stubEnv("ILMU_API_KEY", "made-up");
  sentThread = "";
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const messages = (bodies: string[]): AppendMessage[] =>
  bodies.map((body, i) => ({
    externalId: `m-${i + 1}`,
    sender: "client" as const,
    sentAt: new Date(Date.UTC(2026, 11, 1, 10, i)),
    body,
  }));

describe("appendToDeal", () => {
  it("skips every message whose externalId is already stored for the deal", async () => {
    const { db, inserted } = fakeDb({ existingExternalIds: ["m-1", "m-2"] });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const r = await appendToDeal(db as never, {
      dealId: "deal-1",
      ownerId: "user-1",
      messages: messages(["hi", "again"]),
      names: ["Peer One"],
    });
    // nothing new: no insert, and the model is not called at all
    expect(r).toEqual({ added: 0, termCount: 0 });
    expect(inserted.messages).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("masks the peer's name before the model sees the text", async () => {
    const { db } = fakeDb({});
    vi.stubGlobal("fetch", mockIlmu(termsReply(0, "Peekaboo")));
    await appendToDeal(db as never, {
      dealId: "deal-1",
      ownerId: "user-1",
      messages: [
        { externalId: "m-1", sender: "client", sentAt: new Date(), body: "hello, I am Peer One from Brand Co" },
      ],
      names: ["Peer One"],
    });
    // the name is a [NAME] placeholder in the thread; the brand stays
    expect(sentThread).toContain("[NAME]");
    expect(sentThread).not.toContain("Peer One");
    expect(sentThread).toContain("Brand Co");
  });

  it("masks her own display name in her own messages too", async () => {
    const { db } = fakeDb({});
    vi.stubGlobal("fetch", mockIlmu(termsReply(0, "video")));
    await appendToDeal(db as never, {
      dealId: "deal-1",
      ownerId: "user-1",
      messages: [
        { externalId: "m-1", sender: "creator", sentAt: new Date(), body: "Sara Chin here, price is RM500" },
      ],
      names: ["Sara Chin", "Peer One"],
    });
    expect(sentThread).not.toContain("Sara Chin");
    expect(sentThread).toContain("[NAME] here");
  });

  it("keeps a term on a new message and points it at the right row when there is context", async () => {
    // 3 earlier messages: the new message's ledger index is 3, not 0
    const earlier = [
      { sender: "client" as const, body: "older message 0" },
      { sender: "client" as const, body: "older message 1" },
      { sender: "client" as const, body: "older message 2" },
    ];
    const { db, inserted } = fakeDb({ earlier });
    // a term at index 3 quoting the new message's exact words
    vi.stubGlobal("fetch", mockIlmu(termsReply(3, "can you do a video")));
    const r = await appendToDeal(db as never, {
      dealId: "deal-1",
      ownerId: "user-1",
      messages: [{ externalId: "m-1", sender: "client", sentAt: new Date(), body: "can you do a video" }],
      names: [],
    });
    expect(r).toEqual({ added: 1, termCount: 1 });
    expect(inserted.messages).toHaveLength(1);
    expect(inserted.terms?.[0].source_message_id).toBe(inserted.messages?.[0].id);
  });

  it("inserts no term when the model points at a context message", async () => {
    const earlier = [
      { sender: "client" as const, body: "older message 0" },
      { sender: "client" as const, body: "older message 1" },
      { sender: "client" as const, body: "older message 2" },
    ];
    const { db, inserted } = fakeDb({ earlier });
    // a term at index 0 quoting the first context message's exact words
    vi.stubGlobal("fetch", mockIlmu(termsReply(0, "older message 0")));
    const r = await appendToDeal(db as never, {
      dealId: "deal-1",
      ownerId: "user-1",
      messages: [{ externalId: "m-1", sender: "client", sentAt: new Date(), body: "can you do a video" }],
      names: [],
    });
    expect(r).toEqual({ added: 1, termCount: 0 });
    expect(inserted.terms).toBeUndefined();
  });

  it("inserts nothing when the ILMU call fails (extraction before insert)", async () => {
    const { db, inserted } = fakeDb({});
    const fetchMock = vi.fn(async () => new Response("error", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const err = await appendToDeal(db as never, {
      dealId: "deal-1",
      ownerId: "user-1",
      messages: [{ externalId: "m-1", sender: "client", sentAt: new Date(), body: "hello" }],
      names: [],
    }).catch((e) => e);
    expect((err as Error).message).toContain("extraction failed");
    expect(fetchMock).toHaveBeenCalledTimes(2); // both models tried
    expect(inserted.messages).toBeUndefined();
    expect(inserted.terms).toBeUndefined();
  });

  it("inserts a term pointing at the right new message", async () => {
    const { db, inserted } = fakeDb({});
    vi.stubGlobal("fetch", mockIlmu(termsReply(1, "RM500 for the video")));
    const r = await appendToDeal(db as never, {
      dealId: "deal-1",
      ownerId: "user-1",
      messages: [
        { externalId: "m-1", sender: "client", sentAt: new Date(), body: "hi there" },
        { externalId: "m-2", sender: "client", sentAt: new Date(), body: "RM500 for the video ok?" },
      ],
      names: [],
    });
    expect(r).toEqual({ added: 2, termCount: 1 });
    const newIds = inserted.messages?.map((m) => m.id);
    expect(inserted.terms?.[0].source_message_id).toBe(newIds?.[1]);
    expect(inserted.terms?.[0].updated_by).toBe("ai");
  });

  it("inserts the messages with their external ids and masked bodies", async () => {
    const { db, inserted } = fakeDb({});
    vi.stubGlobal("fetch", mockIlmu('{"terms":[]}'));
    await appendToDeal(db as never, {
      dealId: "deal-1",
      ownerId: "user-1",
      messages: [{ externalId: "m-9", sender: "client", sentAt: new Date(Date.UTC(2026, 11, 1)), body: "call me at 012-345 6789" }],
      names: [],
    });
    const row = inserted.messages?.[0];
    expect(row?.external_id).toBe("m-9");
    expect(row?.body).toBe("call me at [PHONE]");
  });
});
