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
  /** stored terms of the deal, as the terms table holds them */
  terms?: Record<string, unknown>[];
  /** error messages the terms insert returns, first to last; null = success */
  termInsertErrors?: (string | null)[];
}) {
  const inserted: Record<string, Record<string, unknown>[]> = {};
  // the first messages select returns the stored external ids, the second the
  // context messages — counted across from() calls
  let messagesSelects = 0;
  // stored term rows, mutated by status updates so the test sees the change
  const termRows: Record<string, unknown>[] = (opts.terms ?? []).map((t) => ({ ...t }));
  // errors handed to successive terms inserts (null = success)
  const termInsertErrors = [...(opts.termInsertErrors ?? [])];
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
              : (opts.earlier ?? []).map((m, i) => ({ id: `ctx-${i}`, ...m }));
        } else if (table === "terms") {
          data = termRows;
        }
        return obj;
      }),
      eq: vi.fn(() => obj),
      not: vi.fn(() => obj),
      in: vi.fn(() => obj),
      order: vi.fn((_col: string, o: { ascending?: boolean }) => {
        // supabase returns the select data in the requested order
        if (o?.ascending === false && Array.isArray(data)) data = [...data].reverse();
        return obj;
      }),
      limit: vi.fn((n: number) => {
        lastLimit = n;
        return obj;
      }),
      update: vi.fn((patch: Record<string, unknown>) => {
        if (table === "terms") {
          // .eq("id", ...) comes after update() in the chain: apply at await
          // time, when the filters are in place
          pendingTermUpdate = { patch };
        }
        return obj;
      }),
      insert: vi.fn(async (rows: Record<string, unknown>[]) => {
        if (table === "terms" && termInsertErrors.length > 0) {
          const error = termInsertErrors.shift();
          if (error != null) return { data: null, error: { message: error } };
        }
        inserted[table] = [...(inserted[table] ?? []), ...rows];
        return { data: null, error: null };
      }),
      // awaiting the builder resolves the pending select (limit applied)
      then: (resolve: (v: unknown) => void, reject: (v: unknown) => void) => {
        if (pendingTermUpdate) {
          const row = termRows.find((r) => r.id === eqFilters.get("id"));
          if (row) Object.assign(row, pendingTermUpdate.patch);
          pendingTermUpdate = null;
        }
        Promise.resolve({ data: (data as unknown[] | null)?.slice(0, lastLimit) ?? data, error: null }).then(
          resolve,
          reject
        );
      },
    };
    // track the .eq filters of the current builder (update is applied at
    // await time, after .eq("id", ...) has been chained)
    const eqFilters = new Map<string, unknown>();
    (obj as Record<string, unknown>).eq = vi.fn((col: string, val: unknown) => {
      eqFilters.set(col, val);
      return obj;
    });
    return obj;
  }
  let pendingTermUpdate: { patch: Record<string, unknown> } | null = null;
  const db = { from: vi.fn((table: string) => builder(table)) };
  return { db, inserted, termRows };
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
    expect(r).toEqual({ added: 0, termCount: 0, settled: 0 });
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
    expect(r).toEqual({ added: 1, termCount: 1, settled: 0 });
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
    expect(r).toEqual({ added: 1, termCount: 0, settled: 0 });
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
    expect(r).toEqual({ added: 2, termCount: 1, settled: 0 });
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

  it("settles a stored proposed fee on a context message when her yes arrives as a new message", async () => {
    // the client's "RM500?" is stored as a proposed fee on context message 0;
    // WhatsApp Business sends one message per call, so her "ok can" arrives
    // later as its own message — the model sees both in one window
    const earlier = [
      { sender: "client" as const, body: "RM500 for the video ok?" },
    ];
    const { db, inserted, termRows } = fakeDb({
      earlier,
      terms: [
        { id: "term-fee", kind: "fee", description: "RM500 fee", source_message_id: "ctx-0", status: "proposed", updated_by: "ai" },
      ],
    });
    const reply = JSON.stringify({
      terms: [
        {
          kind: "fee",
          description: "RM500 fee",
          quote: "RM500 for the video ok?",
          status: "agreed",
          amount: 500,
          sourceMessageIndex: 0,
          decidedInMessageIndex: 1,
          decisionQuote: "ok can",
        },
      ],
    });
    vi.stubGlobal("fetch", mockIlmu(reply));
    const r = await appendToDeal(db as never, {
      dealId: "deal-1",
      ownerId: "user-1",
      messages: [{ externalId: "m-1", sender: "creator", sentAt: new Date(), body: "ok can" }],
      names: [],
    });
    expect(r.settled).toBe(1);
    expect(termRows.find((t) => t.id === "term-fee")?.status).toBe("agreed");
    // no NEW term row was inserted for the context message's offer
    expect(inserted.terms).toBeUndefined();
  });

  it("the sameThing fallback never matches a fee row whose amount differs", async () => {
    // two stored proposed fee rows, RM500 and RM450, both sourced on other
    // messages; the model's agreed term (RM450, on a context index that is
    // neither row's source) describes the same thing but matches only the
    // RM450 offer — "RM500 for 1 reel" and "RM450 for 1 reel" are different offers
    const earlier = [
      { sender: "client" as const, body: "some earlier message" },
      { sender: "client" as const, body: "some other earlier message" },
    ];
    const { db, termRows } = fakeDb({
      earlier,
      terms: [
        { id: "term-500", kind: "fee", description: "RM500 for 1 reel", amount: 500, source_message_id: "ctx-0", status: "proposed", updated_by: "ai" },
        { id: "term-450", kind: "fee", description: "RM450 for 1 reel", amount: 450, source_message_id: "ctx-1", status: "proposed", updated_by: "ai" },
      ],
    });
    const reply = JSON.stringify({
      terms: [
        {
          kind: "fee",
          description: "RM450 for 1 reel",
          quote: "some earlier message",
          status: "agreed",
          amount: 450,
          sourceMessageIndex: 1,
          decidedInMessageIndex: 2,
          decisionQuote: "ok can",
        },
      ],
    });
    vi.stubGlobal("fetch", mockIlmu(reply));
    const r = await appendToDeal(db as never, {
      dealId: "deal-1",
      ownerId: "user-1",
      messages: [{ externalId: "m-1", sender: "creator", sentAt: new Date(), body: "ok can" }],
      names: [],
    });
    expect(r.settled).toBe(1);
    expect(termRows.find((t) => t.id === "term-450")?.status).toBe("agreed");
    expect(termRows.find((t) => t.id === "term-500")?.status).toBe("proposed");
  });

  it("settles a stored proposed term via the dictionary when the model returns nothing", async () => {
    const earlier = [
      { sender: "client" as const, body: "can you do RM500 for the video?" },
    ];
    const { db, termRows } = fakeDb({
      earlier,
      terms: [
        { id: "term-fee", kind: "fee", description: "RM500 fee", source_message_id: "ctx-0", status: "proposed", updated_by: "ai" },
      ],
    });
    vi.stubGlobal("fetch", mockIlmu('{"terms":[]}'));
    const r = await appendToDeal(db as never, {
      dealId: "deal-1",
      ownerId: "user-1",
      messages: [{ externalId: "m-1", sender: "creator", sentAt: new Date(), body: "ok can" }],
      names: [],
    });
    expect(r.settled).toBe(1);
    expect(termRows.find((t) => t.id === "term-fee")?.status).toBe("agreed");
  });

  it("never changes a stored pending term she wrote (updated_by creator)", async () => {
    const earlier = [
      { sender: "client" as const, body: "RM500 for the video ok?" },
    ];
    const { db, termRows } = fakeDb({
      earlier,
      terms: [
        { id: "term-her", kind: "fee", description: "RM500 fee", source_message_id: "ctx-0", status: "proposed", updated_by: "creator" },
      ],
    });
    const reply = JSON.stringify({
      terms: [
        {
          kind: "fee",
          description: "RM500 fee",
          quote: "RM500 for the video ok?",
          status: "agreed",
          amount: 500,
          sourceMessageIndex: 0,
          decidedInMessageIndex: 1,
          decisionQuote: "ok can",
        },
      ],
    });
    vi.stubGlobal("fetch", mockIlmu(reply));
    const r = await appendToDeal(db as never, {
      dealId: "deal-1",
      ownerId: "user-1",
      messages: [{ externalId: "m-1", sender: "creator", sentAt: new Date(), body: "ok can" }],
      names: [],
    });
    expect(r.settled).toBe(0);
    expect(termRows.find((t) => t.id === "term-her")?.status).toBe("proposed");
  });

  it("inserts terms on new messages as today while settling context ones", async () => {
    const earlier = [
      { sender: "client" as const, body: "RM500 for the video ok?" },
    ];
    const { db, inserted, termRows } = fakeDb({
      earlier,
      terms: [
        { id: "term-fee", kind: "fee", description: "RM500 fee", source_message_id: "ctx-0", status: "proposed", updated_by: "ai" },
      ],
    });
    const reply = JSON.stringify({
      terms: [
        {
          kind: "deliverable",
          description: "a Douyin video",
          quote: "can add one Douyin video?",
          status: "proposed",
          amount: null,
          sourceMessageIndex: 1,
        },
      ],
    });
    vi.stubGlobal("fetch", mockIlmu(reply));
    const r = await appendToDeal(db as never, {
      dealId: "deal-1",
      ownerId: "user-1",
      messages: [{ externalId: "m-1", sender: "client", sentAt: new Date(), body: "can add one Douyin video?" }],
      names: [],
    });
    expect(r).toEqual({ added: 1, termCount: 1, settled: 0 });
    expect(inserted.terms).toHaveLength(1);
    expect(inserted.terms?.[0].source_message_id).toBe(inserted.messages?.[0].id);
    expect(termRows.find((t) => t.id === "term-fee")?.status).toBe("proposed");
  });

  it("saves a fee term with its addon flag", async () => {
    const { db, inserted } = fakeDb({});
    const reply = JSON.stringify({
      terms: [
        { kind: "fee", description: "extra story", quote: "extra story RM150", status: "proposed", amount: 150, addon: true, sourceMessageIndex: 0 },
      ],
    });
    vi.stubGlobal("fetch", mockIlmu(reply));
    await appendToDeal(db as never, {
      dealId: "deal-1",
      ownerId: "user-1",
      messages: [{ externalId: "m-1", sender: "client", sentAt: new Date(), body: "extra story RM150" }],
      names: [],
    });
    expect(inserted.terms?.[0].addon).toBe(true);
  });

  it("saves a non-fee term with addon false", async () => {
    const { db, inserted } = fakeDb({});
    vi.stubGlobal("fetch", mockIlmu(termsReply(0, "can you do a video")));
    await appendToDeal(db as never, {
      dealId: "deal-1",
      ownerId: "user-1",
      messages: [{ externalId: "m-1", sender: "client", sentAt: new Date(), body: "can you do a video" }],
      names: [],
    });
    expect(inserted.terms?.[0].addon).toBe(false);
  });

  it("retries the insert without addon when the column does not exist yet", async () => {
    // before migration 0009 runs, the terms table has no addon column
    const { db, inserted } = fakeDb({
      termInsertErrors: ['column "terms.addon" does not exist'],
    });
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
    expect(r.termCount).toBe(1);
    expect(inserted.terms).toHaveLength(1);
    expect("addon" in (inserted.terms?.[0] ?? {})).toBe(false);
  });

  it("throws when the terms insert fails for another reason", async () => {
    const { db } = fakeDb({ termInsertErrors: ["foreign key violation"] });
    vi.stubGlobal("fetch", mockIlmu(termsReply(0, "can you do a video")));
    const err = await appendToDeal(db as never, {
      dealId: "deal-1",
      ownerId: "user-1",
      messages: [{ externalId: "m-1", sender: "client", sentAt: new Date(), body: "can you do a video" }],
      names: [],
    }).catch((e) => e);
    expect((err as Error).message).toBe("foreign key violation");
  });
});
