/**
 * Model test harness: measures the candidate runtime models on the real chats
 * in .realchats/ (local only) AND the committed made-up edge cases in
 * scripts/model-test/cases/ through the same path the app uses (parse ->
 * mask -> extraction -> quote check -> status settle), so the team can pick
 * the model. This is a measurement, not a quality gate: it asserts only that
 * every run finished (ok or a recorded error).
 *
 * Output (git-ignored, nothing else ever leaves .realchats/):
 * - scripts/model-test/out/masked-<label>.txt — the masked numbered thread
 * - scripts/model-test/out/results-<ISO time>.json — every run's numbers and kept terms
 * - one summary table on the console (no message text, no quotes, no keys)
 */
import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { prepareChat } from "@/lib/importPrep";
import { extractTerms, getIlmuConfig, type LedgerMessage } from "@/lib/ilmu";
import { scoreRun, type ExpectedEntry, type ScoreTerm } from "./score";

const MODELS = (process.env.MODEL_TEST_MODELS ?? "ilmu-glm-5.3-flash,ilmu-mini-v3.3")
  .split(",")
  .map((m) => m.trim())
  .filter(Boolean);
const RUNS = parseInt(process.env.MODEL_TEST_RUNS ?? "3", 10);
const CREATOR = process.env.MODEL_TEST_CREATOR ?? "我";
// comma-separated substrings: only chats whose file name contains one run
const FILE_FILTER = (process.env.MODEL_TEST_FILES ?? "")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

const OUT_DIR = path.join(__dirname, "out");

type CaseSource = {
  /** directory holding the .txt chats and their expected.json */
  dir: string;
  /** chat label in the table and the results JSON (real chats stay unlabeled) */
  label: string;
};

const SOURCES: CaseSource[] = [
  { dir: path.resolve(__dirname, "../../.realchats"), label: "" },
  { dir: path.join(__dirname, "cases"), label: "cases" },
];

type ChatCase = {
  /** label in the table and the results JSON, e.g. "cases/case01-counter-chain.txt" */
  chat: string;
  file: string;
  dir: string;
  creator: string;
  expected: ExpectedEntry;
};

const hasApiKey = Boolean(process.env.ILMU_API_KEY);

/** The chats of every source that is present, filtered by MODEL_TEST_FILES. */
function loadCases(): ChatCase[] {
  const cases: ChatCase[] = [];
  for (const { dir, label } of SOURCES) {
    if (!existsSync(dir)) continue;
    const expectedPath = path.join(dir, "expected.json");
    const expectedByChat: Record<string, ExpectedEntry> = existsSync(expectedPath)
      ? JSON.parse(readFileSync(expectedPath, "utf8"))
      : {};
    const files = readdirSync(dir)
      .filter(
        (f) =>
          f.endsWith(".txt") && (FILE_FILTER.length === 0 || FILE_FILTER.some((s) => f.toLowerCase().includes(s)))
      )
      .sort();
    for (const file of files) {
      cases.push({
        chat: label ? `${label}/${file}` : file,
        file,
        dir,
        // an entry's own creator name, else MODEL_TEST_CREATOR
        creator: expectedByChat[file]?.creator ?? CREATOR,
        expected: expectedByChat[file] ?? {},
      });
    }
  }
  return cases;
}

const chatCases = loadCases();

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
    addon?: boolean;
    quote: string;
    sourceMessageIndex: number;
    decidedInMessageIndex: number | null;
  }[];
};

describe.skipIf(!hasApiKey || chatCases.length === 0)("model test harness", () => {
  it("measures every model on every chat", async () => {
    mkdirSync(OUT_DIR, { recursive: true });
    const runs: RunResult[] = [];

    for (const chatCase of chatCases) {
      const text = readFileSync(path.join(chatCase.dir, chatCase.file), "utf8");
      const { messages } = prepareChat(text, chatCase.creator);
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
      writeFileSync(path.join(OUT_DIR, `masked-${chatCase.chat.replace(/\//g, "-")}`), thread + "\n");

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
          let terms: ScoreTerm[] = [];
          try {
            const result = await extractTerms(cfg, ledgerMessages, { models: [model] });
            droppedByQuoteCheck = result.droppedByQuoteCheck;
            terms = result.terms.map((t) => ({
              kind: t.kind,
              description: t.description,
              status: t.status,
              amount: t.amount ?? null,
              addon: t.addon,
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
            chat: chatCase.chat,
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

    // ONE summary table: numbers only — check names and gap labels, never
    // message text or quotes. Each run prints its hand-checked score.
    const header = "model | chat | run | ok | ms | tokens in/out | calls | terms | dropped | score";
    const lines = runs.map((r) => {
      const base =
        `${r.model} | ${r.chat} | ${r.run} | ${r.ok ? "ok" : "error"} | ${r.ms} | ` +
        `${r.promptTokens}/${r.completionTokens} | ${r.calls} | ${r.terms.length} | ${r.droppedByQuoteCheck}`;
      const expected = chatCases.find((c) => c.chat === r.chat)?.expected ?? {};
      const { score, failed } = scoreRun(r.terms, expected);
      return `${base} | ${score}${failed.length > 0 ? ` (${failed.join(", ")})` : ""}`;
    });
    console.log(`\n${header}\n${"-".repeat(header.length)}\n${lines.join("\n")}\n`);

    // measurement, not quality gate: every run must have finished
    expect(runs).toHaveLength(chatCases.length * MODELS.length * RUNS);
    for (const r of runs) expect(r.ok === true || typeof r.error === "string").toBe(true);
  });
});
