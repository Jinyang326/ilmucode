/**
 * A tiny stand-in for the ILMU API (http://127.0.0.1:4010) so the e2e tests
 * exercise the real app + real Supabase without spending any credit and
 * without any request leaving the machine. It answers POST /v1/chat/completions
 * in the OpenAI shape the app expects (src/lib/ilmu.ts).
 *
 * Routes, by what the app sends:
 * - any image part                     -> the fixed screenshot transcript
 * - system prompt "You extract the agreed terms..." -> rule-based terms from
 *   the numbered thread, with quotes that are exact words of their message
 *   (so the app's quote check never drops them)
 * - system prompt "You draft ONE short chat reply"  -> one fixed reply
 * - anything else -> 400
 *
 * GET /__calls returns the request log by kind for assertions. The log never
 * includes the Authorization header (or any header values).
 */
import http from "node:http";

const PORT = 4010;

const TRANSCRIPT = "Client: Hi! Can you do 1 XHS video for RM500?\nMe: Ok can! Post by 5 Dec ya\nClient: 可以加一个抖音视频吗？";
const REPLY = "Sure! An extra Douyin video is RM300 — shall I add it?";

const MOCK_BUDGET = { completion_tokens: 12, prompt_tokens: 34, total_tokens: 46 };

/** Terms for one message, with quotes that are exact substrings of its body. */
function termsForMessage(index, body) {
  const terms = [];
  const fee = body.match(/RM\d+(?:\.\d+)?/);
  if (fee) {
    terms.push({
      kind: "fee",
      description: `${fee[0]} fee`,
      quote: fee[0],
      status: "proposed",
      amount: Number(fee[0].slice(2)),
      sourceMessageIndex: index,
      decidedInMessageIndex: null,
      decisionQuote: null,
    });
  }
  const douyin = body.match(/Douyin|抖音/);
  if (douyin) {
    terms.push({
      kind: "deliverable",
      description: "1 Douyin video",
      quote: douyin[0],
      status: "proposed",
      amount: null,
      sourceMessageIndex: index,
      decidedInMessageIndex: null,
      decisionQuote: null,
    });
  }
  if (body.includes("XHS video")) {
    terms.push({
      kind: "deliverable",
      description: "1 XHS video",
      quote: "XHS video",
      status: "proposed",
      amount: null,
      sourceMessageIndex: index,
      decidedInMessageIndex: null,
      decisionQuote: null,
    });
  }
  return terms;
}

/** The numbered thread the app sends: lines like "[3] CLIENT: text". */
function extractTermsFromThread(userContent) {
  const terms = [];
  for (const m of userContent.matchAll(/^\[(\d+)\] (?:CREATOR|CLIENT): (.*)$/gm)) {
    terms.push(...termsForMessage(Number(m[1]), m[2]));
  }
  return { terms };
}

function reply(body, status = 200, headers = {}) {
  return { body: JSON.stringify(body), status, headers: { "Content-Type": "application/json", ...headers } };
}

const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/__calls") {
    const counts = {};
    for (const k of calls) counts[k] = (counts[k] ?? 0) + 1;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(counts));
    return;
  }
  if (req.method === "POST" && req.url === "/v1/chat/completions") {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "body must be JSON" }));
        return;
      }
      const messages = parsed?.messages ?? [];
      const system = String(messages.find((m) => m.role === "system")?.content ?? "");
      const user = messages.find((m) => m.role === "user")?.content;
      const hasImage =
        Array.isArray(user) && user.some((p) => p && typeof p === "object" && p.type === "image_url");
      const userText = Array.isArray(user)
        ? user.filter((p) => p && typeof p === "object" && p.type === "text").map((p) => p.text).join("\n")
        : String(user ?? "");

      let content = null;
      let kind = null;
      if (hasImage) {
        kind = "image";
        content = TRANSCRIPT;
      } else if (system.startsWith("You extract the agreed terms")) {
        kind = "extract";
        content = JSON.stringify(extractTermsFromThread(userText));
      } else if (system.startsWith("You draft ONE short chat reply")) {
        kind = "reply";
        content = REPLY;
      } else {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "unsupported request" }));
        return;
      }
      calls.push(kind);
      const out = reply({ choices: [{ message: { content } }], usage: { ...MOCK_BUDGET } });
      res.writeHead(out.status, out.headers);
      res.end(out.body);
    });
    return;
  }
  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "not found" }));
});

const calls = [];
server.listen(PORT, "127.0.0.1", () => {
  console.log(`ilmu mock listening on http://127.0.0.1:${PORT}`);
});
