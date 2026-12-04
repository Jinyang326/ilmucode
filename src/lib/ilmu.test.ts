import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  DEFAULT_BASE_URL,
  parseSummary,
  parsePrescreen,
  EXTRACTION_SYSTEM_PROMPT,
  MAX_MESSAGES_PER_CALL,
  MODEL_FALLBACK,
  MODEL_PRIMARY,
  SCREENSHOT_MODELS,
  IlmuError,
  extractTerms,
  extractionWindows,
  getIlmuConfig,
  parseExtraction,
  readScreenshot,
  stripCodeFences,
  type LedgerMessage,
} from "./ilmu";

const cfg = { apiKey: "test-key", baseUrl: "https://example.invalid/v1" };

function ok(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
}

function okWithUsage(content: string, usage: { prompt_tokens: number; completion_tokens: number }): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }], usage }), { status: 200 });
}

function fail(status: number, code: string | null, retryAfter?: string): Response {
  const headers: Record<string, string> = {};
  if (code) headers["x-ilmu-error-code"] = code;
  if (retryAfter) headers["retry-after"] = retryAfter;
  return new Response("error", { status, headers });
}

type SentBody = { model: string; messages: { content: unknown }[]; response_format?: unknown };

function sent(call: unknown[]): SentBody {
  return JSON.parse((call[1] as RequestInit).body as string) as SentBody;
}

/** Labels of the messages a call sent, read from the "[n] SENDER:" prefixes. */
function labelsSent(call: unknown[]): number[] {
  const content = sent(call).messages[1].content as string;
  return [...content.matchAll(/^\[(\d+)\]/gm)].map((m) => Number(m[1]));
}

function thread(count: number, firstLabel = 0): LedgerMessage[] {
  return Array.from({ length: count }, (_, i) => ({
    index: firstLabel + i,
    sender: "client" as const,
    body: `can you do video number ${firstLabel + i}`,
  }));
}

/** A model reply with one term citing the given message, quoting it exactly. */
function termFor(m: LedgerMessage): string {
  return JSON.stringify({
    terms: [
      // description is unique per message so dedup keeps one row per window;
      // the dedup contract (same description = same thing) is tested in
      // termDedupe.test.ts
      { kind: "deliverable", description: m.index < 40 ? `makeup tutorial video` : m.index < 90 ? `skincare unboxing reel` : `customer testimonial compilation`, quote: m.body, status: "proposed", amount: null, sourceMessageIndex: m.index },
    ],
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.ILMU_BASE_URL;
});

describe("stripCodeFences", () => {
  it("removes json code fences", () => {
    expect(stripCodeFences('```json\n{"terms":[]}\n```')).toBe('{"terms":[]}');
  });
  it("leaves plain json untouched", () => {
    expect(stripCodeFences('{"terms":[]}')).toBe('{"terms":[]}');
  });
});

describe("getIlmuConfig", () => {
  it("defaults to the documented ILMU API address", () => {
    process.env.ILMU_API_KEY = "x";
    expect(getIlmuConfig().baseUrl).toBe(DEFAULT_BASE_URL);
    expect(DEFAULT_BASE_URL).toBe("https://api.ilmu.ai/v1");
  });
});

describe("docs/prompts.md", () => {
  it("holds a verbatim copy of the extraction prompt, so the doc cannot drift from the code", () => {
    const doc = readFileSync(path.resolve(__dirname, "../../docs/prompts.md"), "utf8");
    // the fenced block in section 5; the closing fence forces one trailing newline
    const blocks = [...doc.matchAll(/```text\n([\s\S]*?)```/g)].map((m) => m[1].replace(/\n$/, ""));
    expect(blocks.length).toBeGreaterThanOrEqual(1);
    expect(blocks[0]).toBe(EXTRACTION_SYSTEM_PROMPT);
  });
});

describe("parseExtraction", () => {
  it("returns null for text that is not JSON", () => {
    expect(parseExtraction("Sure! Here are the terms: ...")).toBeNull();
  });
  it("returns null for JSON of the wrong shape", () => {
    expect(parseExtraction('{"items":[]}')).toBeNull();
  });
  it("reads fenced JSON", () => {
    expect(parseExtraction('```json\n{"terms":[]}\n```')).toEqual({ terms: [] });
  });
  it("parses a fee with addon true", () => {
    expect(
      parseExtraction(
        JSON.stringify({
          terms: [
            { kind: "fee", description: "extra story", quote: "extra story RM150", status: "agreed", amount: 150, addon: true, sourceMessageIndex: 2 },
          ],
        })
      )
    ).toEqual({
      terms: [
        { kind: "fee", description: "extra story", quote: "extra story RM150", status: "agreed", amount: 150, addon: true, sourceMessageIndex: 2 },
      ],
    });
  });
  it("parses a fee without addon (optional, default false at insert)", () => {
    const r = parseExtraction(
      JSON.stringify({
        terms: [
          { kind: "fee", description: "fee", quote: "RM800 for 1 reel + 2 stories", status: "proposed", amount: 800, sourceMessageIndex: 0 },
        ],
      })
    );
    expect(r?.terms[0].addon).toBeUndefined();
  });
});

describe("extractionWindows", () => {
  it("never sends more than the per-call limit and covers every message once", () => {
    const windows = extractionWindows(120);
    expect(windows).toEqual([
      { contextStart: 0, start: 0, end: 40 },
      { contextStart: 30, start: 40, end: 80 },
      { contextStart: 70, start: 80, end: 120 },
    ]);
    for (const w of windows) expect(w.end - w.contextStart).toBeLessThanOrEqual(MAX_MESSAGES_PER_CALL);
  });
  it("uses one window for a short chat", () => {
    expect(extractionWindows(12)).toEqual([{ contextStart: 0, start: 0, end: 12 }]);
  });
});

describe("extractTerms", () => {
  it("reads a 120-message chat in windows of at most 50 and keeps one term per window", async () => {
    const msgs = thread(120);
    const fetchMock = vi.fn(async (...args: unknown[]) => {
      const labels = labelsSent(args);
      return ok(termFor(msgs[labels[labels.length - 1]]));
    });
    vi.stubGlobal("fetch", fetchMock);
    const r = await extractTerms(cfg, msgs);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const call of fetchMock.mock.calls) expect(labelsSent(call).length).toBeLessThanOrEqual(MAX_MESSAGES_PER_CALL);
    expect(r.terms.map((t) => t.sourceMessageIndex).sort((a, b) => a - b)).toEqual([39, 79, 119]);
    expect(r.droppedByQuoteCheck).toBe(0);
  });

  it("looks messages up by their number, not their position", async () => {
    const msgs = thread(50, 10); // numbers 10..59, as after slice(-50)
    vi.stubGlobal("fetch", vi.fn(async () => ok(termFor(msgs[49]))));
    const r = await extractTerms(cfg, msgs);
    expect(r.terms).toHaveLength(1);
    expect(r.terms[0].sourceMessageIndex).toBe(59);
  });

  it("skips a term on a context message instead of counting it twice", async () => {
    const msgs = thread(60);
    // every window answers with a term on message 35, which is context for the second window
    vi.stubGlobal("fetch", vi.fn(async () => ok(termFor(msgs[35]))));
    const r = await extractTerms(cfg, msgs);
    expect(r.terms.map((t) => t.sourceMessageIndex)).toEqual([35]);
    expect(r.droppedByQuoteCheck).toBe(0); // the second window's copy is skipped, not counted as a failed quote
  });

  it("drops a term whose quote is not in its message", async () => {
    const msgs = thread(3);
    const reply = JSON.stringify({
      terms: [{ kind: "fee", description: "fee", quote: "RM9000 upfront", status: "agreed", amount: 9000, sourceMessageIndex: 1 }],
    });
    vi.stubGlobal("fetch", vi.fn(async () => ok(reply)));
    const r = await extractTerms(cfg, msgs);
    expect(r.terms).toHaveLength(0);
    expect(r.droppedByQuoteCheck).toBe(1);
  });

  it("falls back to the second model when the first replies with text instead of JSON", async () => {
    const msgs = thread(2);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(ok("Sure! Here are the terms: ..."))
      .mockResolvedValueOnce(ok(termFor(msgs[0])));
    vi.stubGlobal("fetch", fetchMock);
    const r = await extractTerms(cfg, msgs);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sent(fetchMock.mock.calls[0]).model).toBe(MODEL_PRIMARY);
    expect(sent(fetchMock.mock.calls[1]).model).toBe(MODEL_FALLBACK);
    expect(r.model).toBe(MODEL_FALLBACK);
    expect(r.terms).toHaveLength(1);
  });

  it("asks for JSON mode only from models that document it", async () => {
    const msgs = thread(1);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(ok("not json"))
      .mockResolvedValueOnce(ok(termFor(msgs[0])));
    vi.stubGlobal("fetch", fetchMock);
    await extractTerms(cfg, msgs);
    expect(sent(fetchMock.mock.calls[0]).response_format).toEqual({ type: "json_object" }); // ilmu-glm-5.3-flash
    expect(sent(fetchMock.mock.calls[1]).response_format).toBeUndefined(); // ilmu-v3.1
  });

  it("stops at once when ILMU says the quota or credit is used up", async () => {
    const fetchMock = vi.fn(async () => fail(429, "billing.token_quota_exhausted"));
    vi.stubGlobal("fetch", fetchMock);
    const err = await extractTerms(cfg, thread(2)).catch((e) => e);
    expect(err).toBeInstanceOf(IlmuError);
    expect((err as IlmuError).isBilling).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries a rate-limit error once, then succeeds", async () => {
    const msgs = thread(1);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(fail(429, "rate_limit.exceeded", "0"))
      .mockResolvedValueOnce(ok(termFor(msgs[0])));
    vi.stubGlobal("fetch", fetchMock);
    const r = await extractTerms(cfg, msgs);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sent(fetchMock.mock.calls[1]).model).toBe(MODEL_PRIMARY);
    expect(r.terms).toHaveLength(1);
  });

  it("keeps the fee agreed when the dictionary finds the creator's direct consent", async () => {
    // the 1 Dec field test: the model marked the fee agreed citing the client's own offer (invalid),
    // but the creator's "ok can" reply IS a consent — the dictionary layer finds it
    const msgs: LedgerMessage[] = [
      { index: 0, sender: "client", body: "OK can lah, RM500 for 1 XHS video, due Fri 5 Dec" },
      { index: 1, sender: "creator", body: "ok can" },
    ];
    const reply = JSON.stringify({
      terms: [
        {
          kind: "fee",
          description: "fee",
          quote: "RM500 for 1 XHS video",
          status: "agreed",
          amount: 500,
          sourceMessageIndex: 0,
          decidedInMessageIndex: 0,
          decisionQuote: "RM500 for 1 XHS video",
        },
      ],
    });
    vi.stubGlobal("fetch", vi.fn(async () => ok(reply)));
    const r = await extractTerms(cfg, msgs);
    expect(r.terms).toHaveLength(1);
    expect(r.terms[0].status).toBe("agreed");
    // the dictionary layer cites the creator's "ok can" message
    expect(r.terms[0].decidedInMessageIndex).toBe(1);
    expect(r.terms[0].decisionQuote).toBe("ok can");
  });

  it("corrects a fee amount the quote does not name", async () => {
    // measured drift: a run labelled a fee "RM300" with amount 380
    const msgs: LedgerMessage[] = [
      { index: 0, sender: "client", body: "our fee for this is RM380" },
    ];
    const reply = JSON.stringify({
      terms: [
        { kind: "fee", description: "RM300 fee", quote: "RM380", status: "proposed", amount: 300, sourceMessageIndex: 0 },
      ],
    });
    vi.stubGlobal("fetch", vi.fn(async () => ok(reply)));
    const r = await extractTerms(cfg, msgs);
    expect(r.terms[0].amount).toBe(380);
  });

  it("unsets a fee amount the quote does not name when the quote holds several RM amounts", async () => {
    const msgs: LedgerMessage[] = [
      { index: 0, sender: "client", body: "RM250 now and RM100 later ok?" },
    ];
    const reply = JSON.stringify({
      terms: [
        { kind: "fee", description: "split fee", quote: "RM250 now and RM100 later", status: "proposed", amount: 350, sourceMessageIndex: 0 },
      ],
    });
    vi.stubGlobal("fetch", vi.fn(async () => ok(reply)));
    const r = await extractTerms(cfg, msgs);
    expect(r.terms[0].amount).toBeNull();
  });

  it("returns the fee as agreed when the yes is in the later message from the other side", async () => {
    const msgs: LedgerMessage[] = [
      { index: 0, sender: "client", body: "OK can lah, RM500 for 1 XHS video, due Fri 5 Dec" },
      { index: 1, sender: "creator", body: "ok deal" },
    ];
    const reply = JSON.stringify({
      terms: [
        {
          kind: "fee",
          description: "fee",
          quote: "RM500 for 1 XHS video",
          status: "agreed",
          amount: 500,
          sourceMessageIndex: 0,
          decidedInMessageIndex: 1,
          decisionQuote: "ok deal",
        },
      ],
    });
    vi.stubGlobal("fetch", vi.fn(async () => ok(reply)));
    const r = await extractTerms(cfg, msgs);
    expect(r.terms).toHaveLength(1);
    expect(r.terms[0].status).toBe("agreed");
    expect(r.terms[0].decidedInMessageIndex).toBe(1);
    expect(r.terms[0].decisionQuote).toBe("ok deal");
  });

  it("a fee agreed by a reply naming another price goes back to proposed", async () => {
    // measured case10 run 2: RM1,500 ("can do 1,500 for 2 videos") came back
    // agreed with decisionQuote "ok can 1.3k" — the yes was for RM1,300
    const msgs: LedgerMessage[] = [
      { index: 0, sender: "creator", body: "can do 1,500 for 2 videos" },
      { index: 1, sender: "client", body: "ok can 1.3k" },
    ];
    const reply = JSON.stringify({
      terms: [
        {
          kind: "fee",
          description: "fee",
          quote: "can do 1,500 for 2 videos",
          status: "agreed",
          amount: 1500,
          sourceMessageIndex: 0,
          decidedInMessageIndex: 1,
          decisionQuote: "ok can 1.3k",
        },
      ],
    });
    vi.stubGlobal("fetch", vi.fn(async () => ok(reply)));
    const r = await extractTerms(cfg, msgs);
    expect(r.terms).toHaveLength(1);
    expect(r.terms[0].status).toBe("proposed");
    expect(r.terms[0].decidedInMessageIndex).toBeNull();
    expect(r.terms[0].decisionQuote).toBeNull();
    expect(r.terms[0].amount).toBe(1500);
  });

  it("a fee agreed by a plain yes with no price stays agreed", async () => {
    const msgs: LedgerMessage[] = [
      { index: 0, sender: "creator", body: "can do RM1,500 for 2 videos" },
      { index: 1, sender: "client", body: "ok can" },
    ];
    const reply = JSON.stringify({
      terms: [
        {
          kind: "fee",
          description: "fee",
          quote: "can do RM1,500 for 2 videos",
          status: "agreed",
          amount: 1500,
          sourceMessageIndex: 0,
          decidedInMessageIndex: 1,
          decisionQuote: "ok can",
        },
      ],
    });
    vi.stubGlobal("fetch", vi.fn(async () => ok(reply)));
    const r = await extractTerms(cfg, msgs);
    expect(r.terms[0].status).toBe("agreed");
    expect(r.terms[0].decidedInMessageIndex).toBe(1);
  });

  it("sends the no-capture header on every call", async () => {
    const msgs = thread(1);
    const fetchMock = vi.fn(async () => ok(termFor(msgs[0])));
    vi.stubGlobal("fetch", fetchMock);
    await extractTerms(cfg, msgs);
    const headers = (fetchMock.mock.calls[0] as unknown[])[1] as RequestInit;
    expect((headers.headers as Record<string, string>)["X-ILMU-No-Capture"]).toBe("true");
  });

  it("calls only the model given in opts.models, with no fallback", async () => {
    const msgs = thread(1);
    const fetchMock = vi.fn(async () => ok("not json")); // bad JSON would normally trigger the fallback
    vi.stubGlobal("fetch", fetchMock);
    const err = await extractTerms(cfg, msgs, { models: ["ilmu-mini-v3.3"] }).catch((e) => e);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sent(fetchMock.mock.calls[0]).model).toBe("ilmu-mini-v3.3");
    expect((err as Error).message).toContain("ilmu-mini-v3.3");
    expect((err as Error).message).not.toContain("both models");
  });

  it("reports usage numbers from a successful response through onUsage", async () => {
    // 45 messages = 2 windows, so two calls with only the given model
    const msgs = thread(45);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okWithUsage(termFor(msgs[39]), { prompt_tokens: 120, completion_tokens: 30 }))
      .mockResolvedValueOnce(okWithUsage(termFor(msgs[44]), { prompt_tokens: 200, completion_tokens: 0 }));
    vi.stubGlobal("fetch", fetchMock);
    const seen: { model: string; promptTokens: number; completionTokens: number; ms: number }[] = [];
    const r = await extractTerms({ ...cfg, onUsage: (u) => seen.push(u) }, msgs, {
      models: ["ilmu-mini-v3.3"],
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(r.terms).toHaveLength(2);
    expect(seen.map((u) => [u.model, u.promptTokens, u.completionTokens])).toEqual([
      ["ilmu-mini-v3.3", 120, 30],
      ["ilmu-mini-v3.3", 200, 0],
    ]);
    for (const u of seen) expect(u.ms).toBeGreaterThanOrEqual(0);
  });

  it("reports zero tokens when the response has no usage object", async () => {
    const msgs = thread(1);
    vi.stubGlobal("fetch", vi.fn(async () => ok(termFor(msgs[0]))));
    const seen: { model: string; promptTokens: number; completionTokens: number }[] = [];
    await extractTerms({ ...cfg, onUsage: (u) => seen.push(u) }, msgs, { models: ["ilmu-mini-v3.3"] });
    expect(seen).toHaveLength(1);
    expect(seen[0].promptTokens).toBe(0);
    expect(seen[0].completionTokens).toBe(0);
  });

  it("a description naming a number the quote does not becomes the quote", async () => {
    // measured drift: description "Post by 12 Dec" for the quote
    // "can push posting to 15 Dec instead?"
    const msgs: LedgerMessage[] = [
      { index: 0, sender: "client", body: "can push posting to 15 Dec instead?" },
    ];
    const reply = JSON.stringify({
      terms: [
        { kind: "deadline", description: "Post by 12 Dec", quote: "can push posting to 15 Dec instead?", status: "proposed", amount: null, sourceMessageIndex: 0 },
      ],
    });
    vi.stubGlobal("fetch", vi.fn(async () => ok(reply)));
    const r = await extractTerms(cfg, msgs);
    expect(r.terms[0].description).toBe("can push posting to 15 Dec instead?");
  });

  it("a description whose numbers are all in the quote is kept", async () => {
    const msgs: LedgerMessage[] = [
      { index: 0, sender: "client", body: "post by 12 Dec 2026 ok?" },
    ];
    const reply = JSON.stringify({
      terms: [
        { kind: "deadline", description: "Post by 12 Dec 2026", quote: "post by 12 Dec 2026 ok?", status: "proposed", amount: null, sourceMessageIndex: 0 },
      ],
    });
    vi.stubGlobal("fetch", vi.fn(async () => ok(reply)));
    const r = await extractTerms(cfg, msgs);
    expect(r.terms[0].description).toBe("Post by 12 Dec 2026");
  });

  it("a description with only small numbers the quote may lack is kept", async () => {
    // "1 video" has a single digit, below the 2+ digit threshold
    const msgs: LedgerMessage[] = [
      { index: 0, sender: "client", body: "RM700 for 1 video" },
    ];
    const reply = JSON.stringify({
      terms: [
        { kind: "deliverable", description: "1 video", quote: "RM700 for 1 video", status: "proposed", amount: null, sourceMessageIndex: 0 },
      ],
    });
    vi.stubGlobal("fetch", vi.fn(async () => ok(reply)));
    const r = await extractTerms(cfg, msgs);
    expect(r.terms[0].description).toBe("1 video");
  });

  it("a long quote that replaces the description is capped at 200 characters", async () => {
    const long = "yes ".repeat(150) + "final ok";
    const msgs: LedgerMessage[] = [
      { index: 0, sender: "client", body: `RM700 for 1 video ${long}` },
    ];
    const reply = JSON.stringify({
      terms: [
        { kind: "deliverable", description: "2 videos 15 Dec", quote: `RM700 for 1 video ${long}`, status: "proposed", amount: null, sourceMessageIndex: 0 },
      ],
    });
    vi.stubGlobal("fetch", vi.fn(async () => ok(reply)));
    const r = await extractTerms(cfg, msgs);
    expect(r.terms[0].description).toBe(`RM700 for 1 video ${long}`.trim().slice(0, 200));
    expect(r.terms[0].description.length).toBeLessThanOrEqual(200);
  });

  it("a quote that names no 2+ digit number keeps the description", async () => {
    // measured (chat1 run 1): description "Creator asked whether RM350 covers
    // transport" for the quote "没有，这是overall payment" was replaced by the
    // quote, losing the word "transport" — the quote contradicts nothing
    const msgs: LedgerMessage[] = [
      { index: 0, sender: "creator", body: "没有，这是overall payment" },
    ];
    const reply = JSON.stringify({
      terms: [
        { kind: "other", description: "Creator asked whether RM350 covers transport", quote: "没有，这是overall payment", status: "proposed", amount: null, sourceMessageIndex: 0 },
      ],
    });
    vi.stubGlobal("fetch", vi.fn(async () => ok(reply)));
    const r = await extractTerms(cfg, msgs);
    expect(r.terms[0].description).toBe("Creator asked whether RM350 covers transport");
  });

  it("a quote whose only number is small keeps the description ('RM350 covers transport' vs 'ok 2 videos')", async () => {
    // the description's 350 is unconfirmed, but the quote's "2 videos" names
    // no 2+ digit run, so there is no conflict to resolve — replacing would
    // throw away the word "transport"
    const msgs: LedgerMessage[] = [
      { index: 0, sender: "creator", body: "ok 2 videos" },
    ];
    const reply = JSON.stringify({
      terms: [
        { kind: "other", description: "Creator asked whether RM350 covers transport", quote: "ok 2 videos", status: "proposed", amount: null, sourceMessageIndex: 0 },
      ],
    });
    vi.stubGlobal("fetch", vi.fn(async () => ok(reply)));
    const r = await extractTerms(cfg, msgs);
    expect(r.terms[0].description).toBe("Creator asked whether RM350 covers transport");
  });

  it("a k-form in the quote covers the description's plain number: 'rm1.2k' vs 'RM1,200' keeps the description", async () => {
    // measured: description "Client proposes RM1,200 budget" for the quote
    // "budget for the campaign rm1.2k, can?" was replaced by the raw quote
    const msgs: LedgerMessage[] = [
      { index: 0, sender: "client", body: "budget for the campaign rm1.2k, can?" },
    ];
    const reply = JSON.stringify({
      terms: [
        { kind: "fee", description: "Client proposes RM1,200 budget", quote: "budget for the campaign rm1.2k, can?", status: "proposed", amount: null, sourceMessageIndex: 0 },
      ],
    });
    vi.stubGlobal("fetch", vi.fn(async () => ok(reply)));
    const r = await extractTerms(cfg, msgs);
    expect(r.terms[0].description).toBe("Client proposes RM1,200 budget");
  });

  it("a k followed by a letter is not a number: '2kg' adds no 2000", async () => {
    // the description's 2000 is not covered by the quote's "2kg", but the
    // quote names no 2+ digit run either: no real conflict, so the
    // description stays
    const msgs: LedgerMessage[] = [
      { index: 0, sender: "client", body: "can include 2kg of props?" },
    ];
    const reply = JSON.stringify({
      terms: [
        { kind: "deliverable", description: "2000 grams of props", quote: "can include 2kg of props?", status: "proposed", amount: null, sourceMessageIndex: 0 },
      ],
    });
    vi.stubGlobal("fetch", vi.fn(async () => ok(reply)));
    const r = await extractTerms(cfg, msgs);
    expect(r.terms[0].description).toBe("2000 grams of props");
  });

  it("retries once when the reply has no fee but the window holds a price", async () => {
    const msgs: LedgerMessage[] = [
      { index: 0, sender: "client", body: "hello" },
      { index: 1, sender: "creator", body: "RM700 for 1 video" },
    ];
    const feeReply = JSON.stringify({
      terms: [
        { kind: "fee", description: "fee", quote: "RM700 for 1 video", status: "proposed", amount: 700, sourceMessageIndex: 1 },
      ],
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(ok('{"terms":[]}'))
      .mockResolvedValueOnce(ok(feeReply));
    vi.stubGlobal("fetch", fetchMock);
    const r = await extractTerms(cfg, msgs);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(r.terms[0].kind).toBe("fee");
    expect(r.terms[0].amount).toBe(700);
  });

  it("makes no second call when the reply already has a fee", async () => {
    const msgs: LedgerMessage[] = [
      { index: 0, sender: "creator", body: "RM700 for 1 video" },
    ];
    const feeReply = JSON.stringify({
      terms: [
        { kind: "fee", description: "fee", quote: "RM700 for 1 video", status: "proposed", amount: 700, sourceMessageIndex: 0 },
      ],
    });
    const fetchMock = vi.fn(async () => ok(feeReply));
    vi.stubGlobal("fetch", fetchMock);
    await extractTerms(cfg, msgs);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("makes no second call when the window holds no price and no request", async () => {
    const msgs: LedgerMessage[] = [
      { index: 0, sender: "client", body: "thanks for the update!" },
    ];
    const fetchMock = vi.fn(async () => ok('{"terms":[]}'));
    vi.stubGlobal("fetch", fetchMock);
    await extractTerms(cfg, msgs);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries when the reply's fee fails the quote check and keeps the retry's valid fee", async () => {
    // measured case10: the model returns a fee whose quote fails the quote
    // check (wrong message or reworded words), so the fee is dropped later
    // and no fee survives — the retry then names the price correctly
    const msgs: LedgerMessage[] = [
      { index: 0, sender: "client", body: "hello" },
      { index: 1, sender: "creator", body: "RM700 for 1 video" },
    ];
    const badFeeReply = JSON.stringify({
      terms: [
        // wrong source message AND a reworded quote: fails checkQuote
        { kind: "fee", description: "fee", quote: "can do RM700 for one video", status: "proposed", amount: 700, sourceMessageIndex: 0 },
      ],
    });
    const goodFeeReply = JSON.stringify({
      terms: [
        { kind: "fee", description: "fee", quote: "RM700 for 1 video", status: "proposed", amount: 700, sourceMessageIndex: 1 },
      ],
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(ok(badFeeReply))
      .mockResolvedValueOnce(ok(goodFeeReply));
    vi.stubGlobal("fetch", fetchMock);
    const r = await extractTerms(cfg, msgs);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(r.terms).toHaveLength(1);
    expect(r.terms[0].kind).toBe("fee");
    expect(r.terms[0].sourceMessageIndex).toBe(1);
    expect(r.terms[0].amount).toBe(700);
    expect(r.droppedByQuoteCheck).toBe(0); // the bad fee never reached the ledger: the retry replaced it
  });

  it("makes no second call when the reply already has a quote-passing fee", async () => {
    const msgs: LedgerMessage[] = [
      { index: 0, sender: "creator", body: "RM700 for 1 video" },
    ];
    const feeReply = JSON.stringify({
      terms: [
        { kind: "fee", description: "fee", quote: "RM700 for 1 video", status: "proposed", amount: 700, sourceMessageIndex: 0 },
      ],
    });
    const fetchMock = vi.fn(async () => ok(feeReply));
    vi.stubGlobal("fetch", fetchMock);
    await extractTerms(cfg, msgs);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the first reply's terms when the retry is worse (no fee)", async () => {
    // the first reply holds a bad fee (quote fails the check) plus a valid
    // deliverable; the retry has no fee and no valid term, so the FIRST
    // reply wins the tie-break and its terms are kept
    const msgs: LedgerMessage[] = [
      { index: 0, sender: "client", body: "hello can you do 1 video" },
      { index: 1, sender: "creator", body: "RM700 for 1 video" },
    ];
    const firstReply = JSON.stringify({
      terms: [
        // wrong source message AND a reworded quote: fails checkQuote
        { kind: "fee", description: "fee", quote: "can do RM700 for one video", status: "proposed", amount: 700, sourceMessageIndex: 0 },
        { kind: "deliverable", description: "1 video", quote: "hello can you do 1 video", status: "proposed", amount: null, sourceMessageIndex: 0 },
      ],
    });
    const worseReply = JSON.stringify({
      terms: [
        { kind: "deliverable", description: "one video", quote: "sure can do one video", status: "proposed", amount: null, sourceMessageIndex: 0 },
      ],
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(ok(firstReply))
      .mockResolvedValueOnce(ok(worseReply));
    vi.stubGlobal("fetch", fetchMock);
    const r = await extractTerms(cfg, msgs);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // the first reply's terms were kept: the valid deliverable, with the bad
    // fee dropped by the quote check; the retry's terms never reached the ledger
    expect(r.terms).toHaveLength(1);
    expect(r.terms[0].description).toBe("1 video");
    expect(r.droppedByQuoteCheck).toBe(1);
  });

  it("never makes more than 2 calls per window, whatever the replies", async () => {
    const msgs: LedgerMessage[] = [
      { index: 0, sender: "creator", body: "RM700 for 1 video" },
    ];
    const fetchMock = vi.fn(async () => ok('{"terms":[]}'));
    vi.stubGlobal("fetch", fetchMock);
    const r = await extractTerms(cfg, msgs);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(r.terms).toHaveLength(0);
  });

  it("a yes in a later window upgrades the offer the earlier window kept", async () => {
    // 60 messages: window 1 keeps the offer at index 35 (client), window 2
    // returns it again with her "ok can" at index 45 as the decision
    const msgs: LedgerMessage[] = Array.from({ length: 60 }, (_, i) => ({
      index: i,
      sender: i === 45 ? ("creator" as const) : ("client" as const),
      body:
        i === 35
          ? "can you do RM500 for the video?"
          : i === 45
            ? "ok can"
            : `message number ${i}`,
    }));
    const offerReply = JSON.stringify({
      terms: [
        { kind: "fee", description: "RM500 fee", quote: "can you do RM500 for the video?", status: "proposed", amount: 500, sourceMessageIndex: 35 },
      ],
    });
    const decisionReply = JSON.stringify({
      terms: [
        {
          kind: "fee",
          description: "RM500 fee",
          quote: "can you do RM500 for the video?",
          status: "agreed",
          amount: 500,
          sourceMessageIndex: 35,
          decidedInMessageIndex: 45,
          decisionQuote: "ok can",
        },
      ],
    });
    const fetchMock = vi.fn(async (...args: unknown[]) => {
      // window 1 holds messages 0..39, window 2 holds 30..59
      const labels = labelsSent(args);
      return ok(labels[labels.length - 1] < 40 ? offerReply : decisionReply);
    });
    vi.stubGlobal("fetch", fetchMock);
    const r = await extractTerms(cfg, msgs);
    expect(r.terms).toHaveLength(1);
    expect(r.terms[0].status).toBe("agreed");
    expect(r.terms[0].sourceMessageIndex).toBe(35);
    expect(r.terms[0].decidedInMessageIndex).toBe(45);
    expect(r.terms[0].decisionQuote).toBe("ok can");
  });

  it("a context term whose decision fails settleStatus upgrades nothing", async () => {
    // window 2 returns the offer at 35 "agreed" by a question at 45 (same
    // side, not a decision): the kept term stays proposed
    const msgs: LedgerMessage[] = Array.from({ length: 60 }, (_, i) => ({
      index: i,
      sender: "client" as const,
      body: i === 35 ? "can you do RM500 for the video?" : `message number ${i}`,
    }));
    const offerReply = JSON.stringify({
      terms: [
        { kind: "fee", description: "RM500 fee", quote: "can you do RM500 for the video?", status: "proposed", amount: 500, sourceMessageIndex: 35 },
      ],
    });
    const decisionReply = JSON.stringify({
      terms: [
        {
          kind: "fee",
          description: "RM500 fee",
          quote: "can you do RM500 for the video?",
          status: "agreed",
          amount: 500,
          sourceMessageIndex: 35,
          decidedInMessageIndex: 45,
          decisionQuote: "message number 45",
        },
      ],
    });
    const fetchMock = vi.fn(async (...args: unknown[]) => {
      const labels = labelsSent(args);
      return ok(labels[labels.length - 1] < 40 ? offerReply : decisionReply);
    });
    vi.stubGlobal("fetch", fetchMock);
    const r = await extractTerms(cfg, msgs);
    expect(r.terms).toHaveLength(1);
    expect(r.terms[0].status).toBe("proposed");
    expect(r.terms[0].decidedInMessageIndex).toBeNull();
  });
});

describe("readScreenshot", () => {
  // a call's user content, as sent by readScreenshot: [text, image]
  function contentSent(call: unknown[]): { text: string; image_url: { url: string } }[] {
    return sent(call).messages[1].content as { text: string; image_url: { url: string } }[];
  }

  it("sends the image as an image_url data URL with the given mime type", async () => {
    const fetchMock = vi.fn(async () => ok("Client: hello"));
    vi.stubGlobal("fetch", fetchMock);
    await readScreenshot(cfg, "QUJD", "image/png");
    const parts = contentSent(fetchMock.mock.calls[0]);
    expect(parts).toEqual([
      { type: "text", text: "Transcribe this chat screenshot." },
      { type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } },
    ]);
  });

  it("uses SCREENSHOT_MODELS[0] first and falls back to SCREENSHOT_MODELS[1]", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(fail(500, null))
      .mockResolvedValueOnce(ok("Client: hello"));
    vi.stubGlobal("fetch", fetchMock);
    const text = await readScreenshot(cfg, "QUJD", "image/jpeg");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sent(fetchMock.mock.calls[0]).model).toBe(SCREENSHOT_MODELS[0]);
    expect(sent(fetchMock.mock.calls[1]).model).toBe(SCREENSHOT_MODELS[1]);
    expect(text).toBe("Client: hello");
  });

  it("rethrows a billing error without trying the second model", async () => {
    const fetchMock = vi.fn(async () => fail(402, "billing.credit_exhausted"));
    vi.stubGlobal("fetch", fetchMock);
    const err = await readScreenshot(cfg, "QUJD", "image/jpeg").catch((e) => e);
    expect(err).toBeInstanceOf(IlmuError);
    expect((err as IlmuError).isBilling).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("parseSummary", () => {
  it("reads the summary and the topic flags", () => {
    const r = parseSummary(
      '```json\n{"summary":"Brand wants one Reel.","mentions":{"fee":true,"deliverables":true,"deadline":false,"usage_rights":false,"payment":false,"revisions":false}}\n```'
    );
    expect(r).toEqual({
      summary: "Brand wants one Reel.",
      agreed: [],
      open: [],
      mentions: { fee: true, deliverables: true, deadline: false, usage_rights: false, payment: false, revisions: false },
    });
  });

  it("reads the agreed and open lists, keeps long text whole, caps open at 4", () => {
    const long = "A skincare brand from Penang wants a three-video series for their new sunscreen launch next month.";
    const r = parseSummary(
      JSON.stringify({
        summary: long,
        agreed: ["RM800 for 1 Reel + 2 Stories", "  "],
        open: ["Deadline not set", "No amount for the extra story", "Usage rights not discussed", "Payment date unknown", "Revisions not discussed"],
        mentions: { fee: true, deliverables: true, deadline: false, usage_rights: false, payment: false, revisions: false },
      })
    );
    expect(r?.summary).toBe(long);
    expect(r?.agreed).toEqual(["RM800 for 1 Reel + 2 Stories"]);
    expect(r?.open).toHaveLength(4);
  });

  it("returns null for a reply without every flag", () => {
    expect(parseSummary('{"summary":"hi","mentions":{"fee":true}}')).toBeNull();
    expect(parseSummary("not json")).toBeNull();
  });
});

describe("parsePrescreen", () => {
  it("reads work and a short reason", () => {
    expect(parsePrescreen('{"work":true,"why":"asks about a paid Reel collab"}')).toEqual({
      work: true,
      why: "asks about a paid Reel collab",
    });
  });
  it("returns null for anything else", () => {
    expect(parsePrescreen('{"work":"yes"}')).toBeNull();
    expect(parsePrescreen("hello")).toBeNull();
  });
});
