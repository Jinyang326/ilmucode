/**
 * Model test harness: measures the candidate runtime models on the real chats
 * in .realchats/ through the same path the app uses (parse -> mask ->
 * extraction -> quote check -> status settle), so the team can pick the model.
 * This is a measurement, not a quality gate: it asserts only that every run
 * finished (ok or a recorded error).
 *
 * Output (git-ignored, nothing else ever leaves .realchats/):
 * - scripts/model-test/out/masked-<file>.txt — the masked numbered thread
 * - scripts/model-test/out/results-<ISO time>.json — every run's numbers and kept terms
 * - one summary table on the console (no message text, no quotes, no keys)
 */
import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { prepareChat } from "@/lib/importPrep";
import { extractTerms, getIlmuConfig, type LedgerMessage } from "@/lib/ilmu";
import { currentTerms } from "@/lib/currentTerms";

const MODELS = (process.env.MODEL_TEST_MODELS ?? "ilmu-glm-5.3-flash,ilmu-mini-v3.3")
  .split(",")
  .map((m) => m.trim())
  .filter(Boolean);
const RUNS = parseInt(process.env.MODEL_TEST_RUNS ?? "3", 10);
const CREATOR = process.env.MODEL_TEST_CREATOR ?? "我";

const REALCHATS_DIR = path.resolve(__dirname, "../../.realchats");
const OUT_DIR = path.join(__dirname, "out");

const hasApiKey = Boolean(process.env.ILMU_API_KEY);
const chatFiles = existsSync(REALCHATS_DIR)
  ? readdirSync(REALCHATS_DIR).filter((f) => f.endsWith(".txt")).sort()
  : [];

type RunResult = {
  model: string;
  chat: string;
  run: number;
  ok: boolean;
  error: string | null;
  ms: number;
  promptTokens: number;
  completionTokens: number;
  calls: number;
  droppedByQuoteCheck: number;
  terms: {
    kind: string;
    description: string;
    status: string;
    amount: number | null;
    quote: string;
    sourceMessageIndex: number;
    decidedInMessageIndex: number | null;
  }[];
};

/**
 * Score one run's terms against .realchats/expected.json (when it exists):
 * every "current" and "has" check found, no "mustNot" row present. The
 * current-value check applies currentTerms first (latest row of each grouped
 * kind). Failed checks are listed by kind only — never chat text.
 */
function scoreRun(
  terms: RunResult["terms"],
  expected: { current?: unknown[]; has?: unknown[]; mustNot?: unknown[] }
): { score: string; failed: string[] } {
  const grouped = currentTerms(terms, (t) => t.sourceMessageIndex);
  const current = grouped.current;
  const failed: string[] = [];
  let checks = 0;

  const matches = (
    row: { kind?: string | string[]; amount?: number; status?: string | string[]; contains?: string | string[] },
    t: (typeof terms)[number]
  ) => {
    const one = (v: string | string[] | undefined): string[] | null =>
      v === undefined ? null : Array.isArray(v) ? v : [v];
    const kinds = one(row.kind);
    if (kinds && !kinds.includes(t.kind) && !kinds.includes("any")) return false;
    if (row.amount != null && t.amount !== row.amount) return false;
    const statuses = one(row.status);
    if (statuses && !statuses.includes(t.status)) return false;
    const contains = one(row.contains);
    if (contains && !contains.some((c) => t.description.toLowerCase().includes(c.toLowerCase()))) return false;
    return true;
  };

  for (const row of (expected.current ?? []) as { kind?: string; amount?: number; status?: string }[]) {
    checks += 1;
    if (!current.some((t) => matches(row, t))) failed.push(`current/${row.kind ?? "any"}`);
  }
  for (const row of (expected.has ?? []) as { kind?: string; amount?: number; status?: string; contains?: string }[]) {
    checks += 1;
    if (!terms.some((t) => matches(row, t))) failed.push(`has/${row.kind ?? "any"}`);
  }
  for (const row of (expected.mustNot ?? []) as { kind?: string; amount?: number; status?: string; contains?: string }[]) {
    checks += 1;
    if (terms.some((t) => matches(row, t))) failed.push(`mustNot/${row.kind ?? "any"}`);
  }
  return { score: checks === 0 ? "n/a" : `${checks - failed.length}/${checks}`, failed };
}

/** The hand-checked answers, or null when .realchats/expected.json does not exist. */
const expectedByChat: Record<string, { current?: unknown[]; has?: unknown[]; mustNot?: unknown[] }> | null =
  existsSync(path.join(REALCHATS_DIR, "expected.json"))
    ? JSON.parse(readFileSync(path.join(REALCHATS_DIR, "expected.json"), "utf8"))
    : null;

describe.skipIf(!hasApiKey || chatFiles.length === 0)("model test harness", () => {
  it("measures every model on every real chat", async () => {
    mkdirSync(OUT_DIR, { recursive: true });
    const runs: RunResult[] = [];

    for (const file of chatFiles) {
      const text = readFileSync(path.join(REALCHATS_DIR, file), "utf8");
      const { messages } = prepareChat(text, CREATOR);
      // LedgerMessage[] exactly as the import route builds them
      const ledgerMessages: LedgerMessage[] = messages.map((m, i) => ({
        index: i,
        sender: m.sender,
        body: m.body,
      }));
      // the masked numbered thread, the same format extractWindow sends
      const thread = ledgerMessages
        .map((m) => `[${m.index}] ${m.sender === "creator" ? "CREATOR" : "CLIENT"}: ${m.body}`)
        .join("\n");
      writeFileSync(path.join(OUT_DIR, `masked-${file}`), thread + "\n");

      for (const model of MODELS) {
        for (let run = 1; run <= RUNS; run++) {
          let promptTokens = 0;
          let completionTokens = 0;
          let calls = 0;
          const cfg = {
            ...getIlmuConfig(),
            onUsage: (u: { model: string; promptTokens: number; completionTokens: number; ms: number }) => {
              calls += 1;
              promptTokens += u.promptTokens;
              completionTokens += u.completionTokens;
            },
          };
          const started = Date.now();
          let ok = true;
          let error: string | null = null;
          let droppedByQuoteCheck = 0;
          let terms: RunResult["terms"] = [];
          try {
            const result = await extractTerms(cfg, ledgerMessages, { models: [model] });
            droppedByQuoteCheck = result.droppedByQuoteCheck;
            terms = result.terms.map((t) => ({
              kind: t.kind,
              description: t.description,
              status: t.status,
              amount: t.amount ?? null,
              quote: t.quote,
              sourceMessageIndex: t.sourceMessageIndex,
              decidedInMessageIndex: t.decidedInMessageIndex ?? null,
            }));
          } catch (e) {
            ok = false;
            error = (e as Error).message;
          }
          runs.push({
            model,
            chat: file,
            run,
            ok,
            error,
            ms: Date.now() - started,
            promptTokens,
            completionTokens,
            calls,
            droppedByQuoteCheck,
            terms,
          });
        }
      }
    }

    const resultsPath = path.join(OUT_DIR, `results-${new Date().toISOString().replace(/:/g, "-")}.json`);
    writeFileSync(resultsPath, JSON.stringify({ generatedAt: new Date().toISOString(), runs }, null, 2));

    // ONE summary table: numbers only, no message text, no quotes, no keys.
    // With expected.json present, each run also prints its hand-checked score.
    const header = "model | chat | run | ok | ms | tokens in/out | calls | terms | dropped | score";
    const lines = runs.map((r) => {
      const base =
        `${r.model} | ${r.chat} | ${r.run} | ${r.ok ? "ok" : "error"} | ${r.ms} | ` +
        `${r.promptTokens}/${r.completionTokens} | ${r.calls} | ${r.terms.length} | ${r.droppedByQuoteCheck}`;
      if (!expectedByChat) return `${base} | -`;
      const { score, failed } = scoreRun(r.terms, expectedByChat[r.chat] ?? {});
      return `${base} | ${score}${failed.length > 0 ? ` (${failed.join(", ")})` : ""}`;
    });
    console.log(`\n${header}\n${"-".repeat(header.length)}\n${lines.join("\n")}\n`);

    // measurement, not quality gate: every run must have finished
    expect(runs).toHaveLength(chatFiles.length * MODELS.length * RUNS);
    for (const r of runs) expect(r.ok === true || typeof r.error === "string").toBe(true);
  });
});
