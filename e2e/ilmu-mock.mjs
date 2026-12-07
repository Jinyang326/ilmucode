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
 *
 * The WeChat iLink bot API lives here too (the e2e Next server is started
 * with ILINK_API_URL=http://127.0.0.1:4010): ilink/bot/msg/notifystart and
 * ilink/bot/getupdates, which answer only in the "lifecycle" scenario.
 *
 * Scenarios: POST /__scenario {"name":"lifecycle","step":n} switches the
 * Kapso history, the WeChat getupdates feed and the third Instagram
 * conversation to the lifecycle data (growing with the step), so the other
 * specs keep their default data. POST /__scenario {"name":"default"} resets.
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
// the default conversations are dated today, not a fixed day: the inbox
// deletes a pending card nobody answered within 5 days, so a fixed past date
// would make the cards vanish whenever the suite runs later than that
const IG_TODAY = new Date().toISOString().slice(0, 10);

const GRAPH = {
  conversations: [
    { id: CONV_YES, updated_time: `${IG_TODAY}T10:00:00+0000` },
    { id: CONV_NO, updated_time: `${IG_TODAY}T09:00:00+0000` },
  ],
  messages: {
    [CONV_YES]: [
      { id: "ig-mid-1", from: PEER_YES, to: IG_ACCOUNT, created_time: `${IG_TODAY}T09:30:00+0000`, message: "Hi! Can you do 1 XHS video for RM500?" },
      { id: "ig-mid-2", from: IG_ACCOUNT, to: PEER_YES, created_time: `${IG_TODAY}T09:35:00+0000`, message: "Ok can! Post by 5 Dec ya" },
      { id: "ig-mid-3", from: PEER_YES, to: IG_ACCOUNT, created_time: `${IG_TODAY}T10:00:00+0000`, message: "可以加一个抖音视频吗？" },
    ],
    [CONV_NO]: [
      { id: "ig-mid-9", from: PEER_NO, to: IG_ACCOUNT, created_time: `${IG_TODAY}T09:00:00+0000`, message: "never read this" },
    ],
  },
  profiles: {
    [PEER_YES]: { username: "yes_brand", name: "Yes Brand", is_user_follow_business: false, is_business_follow_user: false },
    [PEER_NO]: { username: "no_brand", name: "No Brand", is_user_follow_business: false, is_business_follow_user: false },
  },
};

// ---- scenarios: "default" serves the original data, "lifecycle" the
// deal-lifecycle spec's own WhatsApp history, WeChat feed and third IG
// conversation, growing with the step the spec sets ----
const scenario = { name: "default", step: 0 };
// a fresh WeChat cursor per server start, so a previous run's cursor value
// can never collide (colliding values would replay the message)
const RUN_B = `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;

// ---- the lifecycle spec's own WhatsApp conversation (all ids made up).
// The phone_number_id the signed events carry (pn-lc-1) lives in the spec;
// only the conversation id is the mock's ----
const LC_CONV_ID = "kc-lc-1";
// The Money tab buckets Agreed by the date of the message that named the
// price, so the whole story has to sit in the current month whatever day the
// suite runs: the timestamps are minutes ago (not days, which could cross a
// month edge), keeping the first/rate/counter order
const LC_WA_T0 = Math.floor(Date.now() / 1000) - 600;
const lcWaTs = (offsetSec) => String(LC_WA_T0 + offsetSec);
// what a Yes import reads: the first message only at step 1, then the
// creator's rate and the brand's counter join at step 2 (the live events
// deliver those two; the history mirrors what Kapso would serve)
const LC_WA_FIRST = { id: "lc-wa-0", timestamp: lcWaTs(0), text: "Hi Mei, 1 IG reel for RM300 can?", direction: "inbound" };
const LC_WA_RATE = { id: "lc-wa-1", timestamp: lcWaTs(100), text: "my rate is RM500 for a reel", direction: "outbound" };
const LC_WA_COUNTER = { id: "lc-wa-2", timestamp: lcWaTs(160), text: "budget tight, RM450 final?", direction: "inbound" };
function lcWaHistory() {
  return scenario.step >= 2 ? [LC_WA_FIRST, LC_WA_RATE, LC_WA_COUNTER] : [LC_WA_FIRST];
}

  // ---- the lifecycle spec's WeChat feed (only in the lifecycle scenario):
// one text item she sent to her own bot, growing with the step. The "Me:"
// prefix marks it as her message (the assign route's plain-text parser reads
// "Me:" as the creator), so the mock's extraction settles the RM450 ----
const LC_WECHAT_TEXT = "Me: ok can RM450, post by 15 Dec";
function lcWechatFeed() {
  // get_updates_buf grows, so every poll reads only what is new; the empty
  // cursor means everything has been read
  const feed = scenario.step >= 3 ? [{ id: `lc-wx-${RUN_B}`, text: LC_WECHAT_TEXT }] : [];
  return { cursor: feed.length > 0 ? `lc-cursor-${RUN_B}` : "", feed };
}

// ---- the third Instagram conversation (lifecycle scenario only): the
// add-on negotiation. It lives on its own IG account so the lifecycle spec's
// seeded connection never collides with the instagram-inbox spec's (the
// connections table keys connections by provider + account id globally) ----
const LC_IG_ACCOUNT = "17800000000000029";
const LC_IG_PEER = "17800000000000013";
const LC_IG_CONV = "t-17900000000000003";
// today, so the agreed price's own date sits inside This month whatever day
// the suite runs (see the WhatsApp timestamps above)
const LC_IG_TODAY = new Date().toISOString().slice(0, 10);
const LC_IG_MESSAGES = [
  { id: "lc-ig-1", from: LC_IG_PEER, to: LC_IG_ACCOUNT, created_time: `${LC_IG_TODAY}T09:00:00+0000`, message: "can add 1 IG story? extra story RM150" },
  { id: "lc-ig-2", from: LC_IG_ACCOUNT, to: LC_IG_PEER, created_time: `${LC_IG_TODAY}T09:10:00+0000`, message: "ok can RM150 for the story" },
];
const LC_IG_PROFILE = { username: "lifecycle_brand", name: "Lifecycle Brand", is_user_follow_business: false, is_business_follow_user: false };
// the lifecycle conversation enters the conversation list from step 4
function conversations() {
  if (scenario.name !== "lifecycle" || scenario.step < 4) return GRAPH.conversations;
  return [{ id: LC_IG_CONV, updated_time: `${LC_IG_TODAY}T09:00:00+0000` }, ...GRAPH.conversations];
}
function graphMessages(convId) {
  if (scenario.name === "lifecycle" && convId === LC_IG_CONV) return LC_IG_MESSAGES;
  return GRAPH.messages[convId];
}
function graphProfile(id) {
  if (scenario.name === "lifecycle" && id === LC_IG_PEER) return LC_IG_PROFILE;
  return GRAPH.profiles[id];
}

// ---- fake Kapso WhatsApp history (the Yes decision loads it after consent) ----
const KAPSO_CONV_ID = "kc-e2e-1";
const KAPSO_HISTORY = [
  { id: "wa-mid-1", timestamp: "1795574400", text: "Hi! Can you do 1 XHS video for RM500?", direction: "inbound" },
  { id: "wa-mid-2", timestamp: "1795574460", text: "Ok can! Post by 5 Dec ya", direction: "outbound" },
];

/**
 * Terms for one message, with quotes that are exact substrings of its body:
 * - a fee for every RM amount (and the k-form), addon true when the message
 *   says "extra" (the two rules the lifecycle story needs), false otherwise;
 * - "agreed" when the thread holds a later message from the OTHER side whose
 *   first words are "ok can" AND it names the same amount — with that quote;
 * - a deadline for "post by <date>".
 * A message whose first words are "ok can" is itself a DECISION, not a new
 * price: its own RM mentions confirm an earlier offer and never emit a fee
 * row of their own (otherwise a confirmation with a named price would look
 * like a second offer — the real extraction would never do that).
 * The default scenario's old rules (Douyin/TikTok/XHS deliverables, "Post by
 * 5 Dec ya") keep working: every message gets the deliverable terms too.
 */
function termsForMessage(index, body, thread) {
  const terms = [];
  // a decision message names no offer of its own (see the doc above)
  const isDecision = /^ok can/i.test(body);
  // every RM amount in the message, e.g. "RM300" or the k-form "RM1.5k"
  for (const m of body.matchAll(/RM(\d+(?:\.\d+)?k?)/g)) {
    if (isDecision) continue;
    const amount = m[1].endsWith("k") ? Math.round(Number(m[1].slice(0, -1)) * 1000) : Number(m[1]);
    const addon = /\bextra\b/i.test(body);
    const later = (thread ?? []).find(
      ([i, , b]) => i > index && /^ok can/i.test(b) && new RegExp(`rm${m[1]}`, "i").test(b)
    );
    terms.push({
      kind: "fee",
      description: `${m[0]} fee`,
      quote: m[0],
      status: later ? "agreed" : "proposed",
      amount,
      addon,
      sourceMessageIndex: index,
      decidedInMessageIndex: later ? later[0] : null,
      decisionQuote: later ? later[2].match(/^ok can[^,.]*/i)[0] : null,
    });
  }
  const deadline = body.match(/post by (\d{1,2} \w+)/i);
  if (deadline) {
    const later = (thread ?? []).find(([i, , b]) => i > index && /^ok can/i.test(b));
    terms.push({
      kind: "deadline",
      description: `Post by ${deadline[1]}`,
      quote: deadline[0],
      status: later ? "agreed" : "proposed",
      amount: null,
      sourceMessageIndex: index,
      decidedInMessageIndex: later ? later[0] : null,
      decisionQuote: later ? later[2].match(/^ok can[^,.]*/i)[0] : null,
    });
  }
  const reel = body.match(/IG reel/i);
  if (reel) {
    terms.push({
      kind: "deliverable",
      description: "1 IG reel",
      quote: "IG reel",
      status: "proposed",
      amount: null,
      sourceMessageIndex: index,
      decidedInMessageIndex: null,
      decisionQuote: null,
    });
  }
  const story = body.match(/IG story/i);
  if (story) {
    terms.push({
      kind: "deliverable",
      description: "1 IG story",
      quote: "IG story",
      status: "proposed",
      amount: null,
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
  const thread = [...userContent.matchAll(/^\[(\d+)\] (CREATOR|CLIENT): (.*)$/gm)].map((m) => [
    Number(m[1]),
    m[2],
    m[3],
  ]);
  const terms = [];
  for (const [index, , body] of thread) {
    terms.push(...termsForMessage(index, body, thread));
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

  // ---- scenario switch: the lifecycle spec swaps the served data ----
  if (req.method === "POST" && req.url === "/__scenario") {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "body must be JSON" }));
        return;
      }
      if (body?.name === "lifecycle") {
        scenario.name = "lifecycle";
        scenario.step = Number(body.step ?? 0);
      } else if (body?.name === "default") {
        scenario.name = "default";
        scenario.step = 0;
        // a fresh request log with the fresh data: the lifecycle run's
        // Graph calls (including its consented message reads) must not leak
        // into the default-scenario specs' assertions
        graphRequests.length = 0;
      } else {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: 'name must be "lifecycle" or "default"' }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ scenario: { ...scenario } }));
    });
    return;
  }

  // ---- fake Kapso message history (fields=kapso(direction,content)) ----
  if (req.method === "GET" && req.url.startsWith("/meta/whatsapp/")) {
    const url = new URL(req.url, "http://127.0.0.1");
    const path = url.pathname;
    const conversationId = url.searchParams.get("conversation_id");
    const history =
      scenario.name === "lifecycle"
        ? conversationId === LC_CONV_ID
          ? lcWaHistory()
          : null
        : conversationId === KAPSO_CONV_ID
          ? KAPSO_HISTORY
          : null;
    if (path.endsWith(`/messages`) && history) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          data: history.map((m) => ({
            id: m.id,
            timestamp: m.timestamp,
            text: { body: m.text },
            kapso: { direction: m.direction },
          })),
        })
      );
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
    return;
  }

  // ---- fake iLink WeChat bot API (lifecycle scenario only) ----
  if (req.method === "POST" && (req.url === "/ilink/bot/msg/notifystart" || req.url === "/ilink/bot/getupdates")) {
    if (scenario.name !== "lifecycle") {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ret: -1, errmsg: "scenario not active" }));
      return;
    }
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (req.url === "/ilink/bot/msg/notifystart") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ret: 0 }));
        return;
      }
      // getupdates: the WeChat messages she sent her own bot. The feed is
      // served on every poll whose cursor is not the current one — including
      // two syncs racing each other (both read the feed before either saved
      // the cursor), which the app's external_id dedupe turns into one item
      const { cursor, feed } = lcWechatFeed();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ret: 0,
          msgs: feed.map((m) => ({
            message_id: m.id,
            create_time_ms: Date.now(),
            item_list: [{ type: 1, msg_id: m.id, text_item: { text: m.text } }],
          })),
          get_updates_buf: cursor,
        })
      );
    });
    return;
  }

  // ---- fake Instagram Graph API ----
  if (req.method === "GET" && req.url.startsWith("/v26.0/")) {
    const url = new URL(req.url, "http://127.0.0.1");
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
    if (path === `/${IG_ACCOUNT}/conversations` || path === `/${LC_IG_ACCOUNT}/conversations`) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: conversations() }));
      return;
    }
    const messages = graphMessages(path.slice(1));
    if (messages) {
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
    const profile = graphProfile(path.slice(1));
    if (profile) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(profile));
      return;
    }
    // business_discovery lives under her account path, which also serves the
    // conversation list — answer it only when it was asked for
    if (path === `/${IG_ACCOUNT}` && fields.includes("business_discovery")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ business_discovery: { biography: "brand", followers_count: 1200, name: "Brand" } }));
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
        // the rule-based answer always holds terms, so the app's retry (a
        // window whose newest message looks like a request) would answer the
        // same way twice — serve one call, the mock has no drift
        kind = "extract";
        content = JSON.stringify(extractTermsFromThread(userText));
      } else if (system.startsWith("You read a chat between a content creator")) {
        // the deal summary: a fixed answer good for every mock chat (the
        // lifecycle story's chats are all fee+deliverable+deadline talks)
        kind = "summary";
        content = JSON.stringify({
          summary: "The brand wants one video and may add an extra story.",
          agreed: [],
          open: [],
          mentions: { fee: true, deliverables: true, deadline: true, usage_rights: false, payment: false, revisions: false },
        });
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
