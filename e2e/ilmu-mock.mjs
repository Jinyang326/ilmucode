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
 *
 * It also stands in for the Instagram Graph API under /v26.0 (the e2e Next
 * server is started with INSTAGRAM_API_URL=http://127.0.0.1:4010/v26.0):
 * two fake conversations, one she says Yes to and one she says No to. The
 * message field is only served to a conversation the app asks for by message
 * fields — the /__calls log records which fields each graph request asked
 * for, so the spec can prove no message text was requested for a pending
 * conversation. /insta-login is a tiny page the connect flow can land on.
 */
import http from "node:http";

const PORT = 4010;

const TRANSCRIPT = "Client: Hi! Can you do 1 XHS video for RM500?\nMe: Ok can! Post by 5 Dec ya\nClient: 可以加一个抖音视频吗？";
const REPLY = "Sure! An extra Douyin video is RM300 — shall I add it?";

const MOCK_BUDGET = { completion_tokens: 12, prompt_tokens: 34, total_tokens: 46 };

// ---- fake Instagram Graph API (all ids and names made up) ----
const IG_ACCOUNT = "17800000000000009";
const PEER_YES = "17800000000000011";
const PEER_NO = "17800000000000012";
const CONV_YES = "t-17900000000000001";
const CONV_NO = "t-17900000000000002";

const GRAPH = {
  conversations: [
    { id: CONV_YES, updated_time: "2026-12-01T10:00:00+0000" },
    { id: CONV_NO, updated_time: "2026-12-01T09:00:00+0000" },
  ],
  messages: {
    [CONV_YES]: [
      { id: "ig-mid-1", from: PEER_YES, to: IG_ACCOUNT, created_time: "2026-12-01T09:30:00+0000", message: "Hi! Can you do 1 XHS video for RM500?" },
      { id: "ig-mid-2", from: IG_ACCOUNT, to: PEER_YES, created_time: "2026-12-01T09:35:00+0000", message: "Ok can! Post by 5 Dec ya" },
      { id: "ig-mid-3", from: PEER_YES, to: IG_ACCOUNT, created_time: "2026-12-01T10:00:00+0000", message: "可以加一个抖音视频吗？" },
    ],
    [CONV_NO]: [
      { id: "ig-mid-9", from: PEER_NO, to: IG_ACCOUNT, created_time: "2026-12-01T09:00:00+0000", message: "never read this" },
    ],
  },
  profiles: {
    [PEER_YES]: { username: "yes_brand", name: "Yes Brand", is_user_follow_business: false, is_business_follow_user: false },
    [PEER_NO]: { username: "no_brand", name: "No Brand", is_user_follow_business: false, is_business_follow_user: false },
  },
};

// ---- fake Kapso WhatsApp history (the Yes decision loads it after consent) ----
const KAPSO_CONV_ID = "kc-e2e-1";
const KAPSO_HISTORY = [
  { id: "wa-mid-1", timestamp: "1795574400", text: "Hi! Can you do 1 XHS video for RM500?" },
  { id: "wa-mid-2", timestamp: "1795574460", text: "Ok can! Post by 5 Dec ya" },
];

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
  const tiktok = body.match(/TikTok/i);
  if (tiktok) {
    terms.push({
      kind: "deliverable",
      description: "1 TikTok video",
      quote: "TikTok",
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
    res.end(JSON.stringify({ counts, graphRequests }));
    return;
  }

  // ---- fake Kapso message history (fields=kapso(direction,content)) ----
  if (req.method === "GET" && req.url.startsWith("/meta/whatsapp/")) {
    const url = new URL(req.url, "http://127.0.0.1");
    const path = url.pathname;
    if (path.endsWith(`/messages`) && url.searchParams.get("conversation_id") === KAPSO_CONV_ID) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          data: KAPSO_HISTORY.map((m) => ({
            id: m.id,
            timestamp: m.timestamp,
            text: { body: m.text },
            kapso: { direction: m.id === "wa-mid-2" ? "outbound" : "inbound" },
          })),
        })
      );
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
    return;
  }

  // ---- fake Instagram Graph API ----
  if (req.method === "GET" && req.url.startsWith("/v26.0/")) {    const url = new URL(req.url, "http://127.0.0.1");
    const path = url.pathname.replace(/^\/v26\.0/, "");
    const fields = url.searchParams.get("fields") ?? "";
    // record what fields were asked, so the spec proves message was never
    // requested for a pending/no conversation
    graphRequests.push({ path, fields });

    if (path === "/oauth/access_token") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ access_token: "e2e-fake-graph-token" }));
      return;
    }
    if (path === "/me/assigned_instagram_accounts") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: IG_ACCOUNT, username: "e2e_her_account" }] }));
      return;
    }
    if (path === `/${IG_ACCOUNT}/conversations`) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: GRAPH.conversations }));
      return;
    }
    if (GRAPH.messages[path.slice(1)]) {
      const messages = GRAPH.messages[path.slice(1)];
      // "message" must be an exact field token, not the substring of "messages"
      const wantsText = /(?:^|,|\{)message(?:,|\}|$)/.test(fields);
      if (wantsText) {
        // the full readable history, newest first, from as {id: ...}
        const sorted = [...messages].sort((a, b) => b.created_time.localeCompare(a.created_time));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            messages: { data: sorted.map((m) => ({ id: m.id, created_time: m.created_time, from: { id: m.from }, message: m.message })) },
          })
        );
        return;
      }
      // only who/when: the newest message's from, to, created_time
      const newest = [...messages].sort((a, b) => b.created_time.localeCompare(a.created_time))[0];
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          messages: { data: [{ id: newest.id, from: { id: newest.from }, to: { data: [{ id: newest.to }] }, created_time: newest.created_time }] },
        })
      );
      return;
    }
    if (GRAPH.profiles[path.slice(1)]) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(GRAPH.profiles[path.slice(1)]));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { code: 404, message: "not found" } }));
    return;
  }

  // a stand-in login page for the connect flow (INSTAGRAM_LOGIN_URL)
  if (req.method === "GET" && (req.url === "/insta-login" || req.url.startsWith("/insta-login?"))) {
    const url = new URL(req.url, "http://127.0.0.1");
    const state = url.searchParams.get("state") ?? "";
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(
      `<!doctype html><html><body><h1>Fake Instagram login</h1>` +
        `<p>state: ${state.slice(0, 12)}…</p>` +
        `<a id="continue" href="http://127.0.0.1:3100/api/connect/instagram/callback?code=e2e-fake-code&state=${encodeURIComponent(state)}">Continue</a>` +
        `</body></html>`
    );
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
const graphRequests = [];
server.listen(PORT, "127.0.0.1", () => {
  console.log(`ilmu mock listening on http://127.0.0.1:${PORT}`);
});
