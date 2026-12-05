import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { getDealSummary, ledgerLists, mergeTermTopics, packSummary, unpackSummary, type SummaryTermRow } from "./summary";
import type { ConversationSummary } from "../ilmu";

vi.mock("../ilmu", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    getIlmuConfig: () => ({ apiKey: "test-key", baseUrl: "https://example.invalid/v1" }),
    summarizeConversation: vi.fn(),
  };
});

const none = { fee: false, deliverables: false, deadline: false, usage_rights: false, payment: false, revisions: false };

describe("mergeTermTopics", () => {
  it("a ledger term of any status marks its topic as mentioned", () => {
    expect(
      mergeTermTopics(none, [{ kind: "usage_rights" }, { kind: "payment_date" }, { kind: "other" }])
    ).toEqual({ ...none, usage_rights: true, payment: true });
  });

  it("a fee term counts only with an amount", () => {
    expect(mergeTermTopics(none, [{ kind: "fee", amount: null }])).toEqual(none);
    expect(mergeTermTopics(none, [{ kind: "fee", amount: 500 }])).toEqual({ ...none, fee: true });
  });

  it("keeps what the model already found", () => {
    expect(mergeTermTopics({ ...none, fee: true }, [])).toEqual({ ...none, fee: true });
  });
});

describe("packSummary / unpackSummary", () => {
  it("round-trips the structured summary", () => {
    const v = { summary: "A sports lottery shop wants traffic for commission.", agreed: [], open: ["No amount given yet"] };
    expect(unpackSummary(packSummary(v))).toEqual(v);
  });
  it("an older plain-text summary reads as text with empty lists", () => {
    expect(unpackSummary("Brand wants one Reel.")).toEqual({ summary: "Brand wants one Reel.", agreed: [], open: [] });
  });
});

describe("ledgerLists", () => {
  const t = (over: Partial<SummaryTermRow>): SummaryTermRow => ({
    id: `t-${Math.random()}`,
    kind: "deliverable",
    description: "a video",
    status: "proposed",
    amount: null,
    created_at: "2026-12-01T10:00:00Z",
    ...over,
  });

  it("agreed holds the current fee with its amount, not a rejected earlier one", () => {
    const terms = [
      t({ kind: "fee", description: "RM450 for the video", status: "rejected", amount: 450, created_at: "2026-12-01T10:00:00Z" }),
      t({ kind: "fee", description: "fee for the video", status: "agreed", amount: 400, created_at: "2026-12-02T10:00:00Z" }),
      t({ kind: "deliverable", description: "a Douyin video", status: "proposed", created_at: "2026-12-03T10:00:00Z" }),
    ];
    const { agreed, open } = ledgerLists(terms, { ...none, fee: true, usage_rights: true, payment: true });
    // RM400 is the current fee (the latest by its source message time); the
    // rejected RM450 is not listed at all
    expect(agreed).toEqual(["RM400 - fee for the video"]);
    expect(open).toEqual(["a Douyin video"]);
  });

  it("a fee whose description already holds the amount is not prefixed", () => {
    const { agreed } = ledgerLists(
      [t({ kind: "fee", description: "RM500 for the XHS video", status: "agreed", amount: 500 })],
      { ...none, fee: true }
    );
    expect(agreed).toEqual(["RM500 for the XHS video"]);
  });

  it("a fee whose description holds a DIFFERENT number still gets the prefix", () => {
    // "1 reel" names a count, not the amount: the RM500 is still shown
    const { agreed } = ledgerLists(
      [t({ kind: "fee", description: "Fee for 1 reel", status: "agreed", amount: 500 })],
      { ...none, fee: true }
    );
    expect(agreed).toEqual(["RM500 - Fee for 1 reel"]);
  });

  it("a fee amount written with a thousands separator in the description is recognised", () => {
    const { agreed } = ledgerLists(
      [t({ kind: "fee", description: "RM1,200 for the series", status: "agreed", amount: 1200 })],
      { ...none, fee: true }
    );
    expect(agreed).toEqual(["RM1,200 for the series"]);
  });

  it("no fee amount and nothing agreed gives the not-discussed call-outs", () => {
    const { agreed, open } = ledgerLists(
      [t({ kind: "deliverable", description: "a video", status: "proposed" })],
      none
    );
    expect(agreed).toEqual([]);
    expect(open).toEqual(["a video", "No amount given yet", "Usage rights not discussed", "Payment date not discussed"]);
  });

  it("an agreed add-on is listed under Agreed after the main fee as '+ RM150 - extra story'", () => {
    const terms = [
      t({ kind: "fee", description: "package for 1 reel + 2 stories", status: "agreed", amount: 800, created_at: "2026-12-01T10:00:00Z" }),
      t({ kind: "fee", description: "extra story", status: "agreed", amount: 150, addon: true, created_at: "2026-12-02T10:00:00Z" }),
    ];
    const { agreed, open } = ledgerLists(terms, { ...none, fee: true });
    expect(agreed).toEqual([
      "RM800 - package for 1 reel + 2 stories",
      "+ RM150 - extra story",
    ]);
    expect(open).toEqual(["Usage rights not discussed", "Payment date not discussed"]);
  });

  it("a pending add-on is listed under Still open, not Agreed", () => {
    const terms = [
      t({ kind: "fee", description: "package for 1 reel + 2 stories", status: "agreed", amount: 800, created_at: "2026-12-01T10:00:00Z" }),
      t({ kind: "fee", description: "raw files", status: "proposed", amount: 200, addon: true, created_at: "2026-12-02T10:00:00Z" }),
    ];
    const { agreed, open } = ledgerLists(terms, { ...none, fee: true });
    expect(agreed).toEqual(["RM800 - package for 1 reel + 2 stories"]);
    expect(open).toEqual(["raw files", "Usage rights not discussed", "Payment date not discussed"]);
  });

  it("an add-on whose description already holds the amount gets only the '+' prefix", () => {
    const terms = [
      t({ kind: "fee", description: "RM150 for the extra story", status: "agreed", amount: 150, addon: true, created_at: "2026-12-02T10:00:00Z" }),
    ];
    const { agreed } = ledgerLists(terms, { ...none, fee: true });
    expect(agreed).toEqual(["+ RM150 for the extra story"]);
  });

  it("lists the fee under Agreed even when the rows have no addon field (before migration 0009)", () => {
    // the select is "*" so it works before the addon column exists; the rows
    // then come back without the field at all
    const { agreed } = ledgerLists(
      [
        { id: "t-1", kind: "fee", description: "fee for the video", status: "agreed", amount: 400, created_at: "2026-12-01T10:00:00Z" },
      ],
      { ...none, fee: true }
    );
    expect(agreed).toEqual(["RM400 - fee for the video"]);
  });

  it("stops the open list at 5 items", () => {
    const terms = Array.from({ length: 7 }, (_, i) =>
      t({ kind: "deliverable", description: `open item ${i}`, status: "proposed", created_at: `2026-12-01T10:00:0${i}Z` })
    );
    const { open } = ledgerLists(terms, none);
    expect(open).toHaveLength(5);
    expect(open).toEqual(["open item 0", "open item 1", "open item 2", "open item 3", "open item 4"]);
  });

  it("capped at 6 agreed items", () => {
    const terms = Array.from({ length: 8 }, (_, i) =>
      t({ kind: "deliverable", description: `agreed item ${i}`, status: "agreed", created_at: `2026-12-01T10:00:0${i}Z` })
    );
    expect(ledgerLists(terms, none).agreed).toHaveLength(6);
  });
});

/**
 * A fake Supabase client for getDealSummary: a messages count select, the
 * deal's term rows and a recorded deals update.
 */
function fakeDb(opts: {
  messageCount: number;
  terms?: SummaryTermRow[];
  messages?: { sender: "creator" | "client"; body: string }[];
}) {
  const dealUpdates: Record<string, unknown>[] = [];
  let countSelect = 0;
  const db = {
    from: vi.fn((table: string) => {
      const obj: Record<string, unknown> = {
        select: vi.fn(() => obj),
        eq: vi.fn(() => obj),
        order: vi.fn(() => obj),
        limit: vi.fn(() => obj),
        update: vi.fn((patch: Record<string, unknown>) => {
          dealUpdates.push(patch);
          return obj;
        }),
        then: (resolve: (v: unknown) => void) => {
          if (table === "messages") {
            countSelect += 1;
            // the first messages select is the count (head: true)
            const data = countSelect === 1 ? null : opts.messages ?? [];
            return Promise.resolve({ count: opts.messageCount, data, error: null }).then(resolve);
          }
          if (table === "terms") return Promise.resolve({ data: opts.terms ?? [], error: null }).then(resolve);
          return Promise.resolve({ data: null, error: null }).then(resolve);
        },
      };
      return obj;
    }),
  };
  return { db, dealUpdates };
}

const summaryReply = (over: Partial<ConversationSummary> = {}): ConversationSummary => ({
  summary: "A skincare brand wants one Reel.",
  agreed: [],
  open: [],
  mentions: { ...none },
  ...over,
});

const freshDeal = {
  id: "deal-1",
  summary: null,
  summary_mentions: null,
  summary_message_count: null,
  summary_updated_at: null,
};

beforeEach(() => {
  vi.mocked(summaryReply).mockClear?.();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("getDealSummary", () => {
  it("builds the agreed and open lists from the ledger terms, not the model", async () => {
    const { db } = fakeDb({
      messageCount: 12,
      messages: [{ sender: "client", body: "hi" }],
      terms: [
        { id: "t-1", kind: "fee", description: "RM450 for the video", status: "rejected", amount: 450, created_at: "2026-12-01T10:00:00Z" },
        { id: "t-2", kind: "fee", description: "fee for the video", status: "agreed", amount: 400, created_at: "2026-12-02T10:00:00Z" },
        { id: "t-3", kind: "deliverable", description: "a Douyin video", status: "proposed", amount: null, created_at: "2026-12-03T10:00:00Z" },
      ],
    });
    // the model's own lists say something else: they must not be used
    const { summarizeConversation } = await import("../ilmu");
    vi.mocked(summarizeConversation).mockResolvedValue(
      summaryReply({ agreed: ["RM999 for everything"], open: ["something else"], mentions: { ...none, fee: true, usage_rights: true, payment: true } })
    );
    const r = await getDealSummary(db as never, { ...freshDeal });
    expect(r?.summary).toBe("A skincare brand wants one Reel.");
    expect(r?.agreed).toEqual(["RM400 - fee for the video"]);
    expect(r?.open).toEqual(["a Douyin video"]);
  });

  it("reuses the cached sentence but rebuilds the lists after a stored status change", async () => {
    const terms = [
      { id: "t-2", kind: "fee", description: "fee for the video", status: "agreed", amount: 400, created_at: "2026-12-02T10:00:00Z" },
    ];
    const { db, dealUpdates } = fakeDb({ messageCount: 12, messages: [{ sender: "client", body: "hi" }], terms });
    const { summarizeConversation } = await import("../ilmu");
    vi.mocked(summarizeConversation).mockResolvedValue(summaryReply());
    const first = await getDealSummary(db as never, { ...freshDeal });
    expect(first?.agreed).toEqual(["RM400 - fee for the video"]);
    expect(vi.mocked(summarizeConversation)).toHaveBeenCalledTimes(1);

    // the stored status changes (an outcome tap, an edit), no new message:
    // the cached sentence is reused, the lists are rebuilt
    terms[0].status = "rejected";
    const cached = {
      id: "deal-1",
      summary: packSummary({ summary: first!.summary, agreed: [], open: [] }),
      summary_mentions: first!.mentions,
      summary_message_count: 12,
      summary_updated_at: first!.updatedAt,
    };
    const second = await getDealSummary(db as never, cached);
    expect(vi.mocked(summarizeConversation)).toHaveBeenCalledTimes(1);
    expect(second?.summary).toBe(first?.summary);
    expect(second?.agreed).toEqual([]);
    // the fee row still has its amount, so "No amount given yet" stays off
    // (the Fee chip stays on too: a named price was discussed)
    expect(second?.open).toEqual(["Usage rights not discussed", "Payment date not discussed"]);
    void dealUpdates;
  });

  it("returns null for a deal with no messages", async () => {
    const { db } = fakeDb({ messageCount: 0 });
    expect(await getDealSummary(db as never, { ...freshDeal })).toBeNull();
  });
});
