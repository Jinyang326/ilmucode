/**
 * Chat import parsers. WhatsApp .txt export and pasted text both come through
 * parseWhatsApp; screenshots go through the vision path in ilmu.ts.
 * Export formats differ between iOS/Android and locale: 12h/24h, AM/PM in any
 * case, Chinese time markers, year-first dates, full-width colons, and
 * invisible direction marks at line starts. Date-prefixed lines holding a
 * WhatsApp system notice are collected in systemLines, never messages — the
 * notice can sit in the sender part or in the body after a real sender name
 * (iPhone encryption notices). A date-like line with no sender colon that is
 * not a notice continues the current message instead of being lost.
 */

export type ParsedMessage = {
  sender: "creator" | "client";
  sentAt: Date;
  body: string;
};

// invisible marks WhatsApp puts at line starts (LRM/RLM/BOM/directionality)
const LEADING_MARKS = /^[\u200E\u200F\uFEFF\u202A-\u202E]+/;

// Chat times are wall-clock times in Malaysia (UTC+8) no matter where the app
// runs — Vercel is UTC, so a 3:25 PM message must not become 11:25 PM. The
// offset also reads a message's calendar date back in the chat's zone.
export const CHAT_TZ_OFFSET_MINUTES = 480;

// build the instant of a Malaysia wall-clock time, zone-independent
const fromChatWallClock = (
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second = 0
): Date =>
  new Date(
    Date.UTC(year, month - 1, day, hour, minute, second) -
      CHAT_TZ_OFFSET_MINUTES * 60_000
  );

/** The calendar date of a chat message in the chat's zone (Malaysia), YYYY-MM-DD. */
export function chatDate(d: Date): string {
  return new Date(d.getTime() + CHAT_TZ_OFFSET_MINUTES * 60_000)
    .toISOString()
    .slice(0, 10);
}

// date and time at the start of the line, then an optional "-" separator;
// the sender and body follow. Chinese time markers sit right before the hour,
// AM/PM after it. Chinese-locale exports use 年/月/日 as separators
// (2026年11月30日 下午2:08), with or without square brackets.
const DATE_PREFIX =
  /^\[?(\d{1,4})[/.\-年](\d{1,2})[/.\-月](\d{1,4})日?,?\s*(上午|早上|凌晨|中午|下午|傍晚|晚上)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?\]?\s*[-–]?\s*/i;

// WhatsApp system notices: a "sender" part holding one of these is not a person.
// English phrases are whole words so names like "Lefty Tan" or "Addie" don't match.
const SYSTEM_NOTICE =
  /\b(?:joined using|added|removed|left|changed the group|changed the subject|changed this group|created group|changed their phone number|security code|end-to-end encrypted)\b|加入|移除|退出|更改了|创建了群组|端到端加密/i;

// iPhone exports put the notice in the body, after a real sender name:
// "Glow MY: Messages and calls are end-to-end encrypted..." — the sender part
// passes the check above, so the body needs its own. Anchored at the start
// (after the colon) so a chat that merely quotes a notice stays a message.
const BODY_NOTICE =
  /^(?:messages and calls are end-to-end encrypted|messages to this group are now secured with end-to-end encryption|your security code with|changed their phone number|消息和通话已进行端到端加密)/i;

const firstColon = (s: string): number => {
  const half = s.indexOf(":");
  const full = s.indexOf("：");
  if (half === -1) return full;
  if (full === -1) return half;
  return Math.min(half, full);
};

// The creator's own WhatsApp display name is passed in by the importer UI;
// everything from her is "creator", everything else is "client".
export function parseWhatsApp(
  raw: string,
  creatorName: string,
  yearHint = new Date().getFullYear()
): { messages: ParsedMessage[]; systemLines: string[]; senders: string[] } {
  const lines = raw.replace(/\r/g, "").split("\n");
  const messages: ParsedMessage[] = [];
  const systemLines: string[] = [];
  const senders: string[] = [];
  let current: ParsedMessage | null = null;

  // One day/month order for the whole chat: choosing per line lets a chat
  // mix both orders and reorder its timeline (12/05 read as 12 May lands
  // before 11/15). Any line whose first field is above 12 proves day-first,
  // any line whose second field is above 12 proves month-first; no evidence
  // defaults to day-first (Malaysian exports), evidence for both keeps the
  // per-line rule. Year-first lines (4-digit first field) carry no evidence.
  let dayFirstEvidence = false;
  let monthFirstEvidence = false;
  for (const rawLine of lines) {
    const m = rawLine.replace(LEADING_MARKS, "").match(DATE_PREFIX);
    if (!m || m[1].length === 4) continue;
    if (parseInt(m[1], 10) > 12) dayFirstEvidence = true;
    if (parseInt(m[2], 10) > 12) monthFirstEvidence = true;
  }
  const orderPerLine = dayFirstEvidence && monthFirstEvidence;
  const chatIsDayFirst = !monthFirstEvidence;

  for (const rawLine of lines) {
    const line = rawLine.replace(LEADING_MARKS, "");
    const m = line.match(DATE_PREFIX);
    if (!m) {
      // continuation of a multi-line message
      if (current) current.body += "\n" + line;
      else if (line.trim()) systemLines.push(line);
      continue;
    }
    const rest = line.slice(m[0].length);
    const colon = firstColon(rest);
    const senderPart = colon === -1 ? rest : rest.slice(0, colon);
    // body starts after the colon, with the export's invisible marks skipped
    const bodyPart =
      colon === -1 ? "" : rest.slice(colon + 1).replace(/^[\u200E\u200F\uFEFF\u202A-\u202E\s]+/, "");
    if (
      SYSTEM_NOTICE.test(senderPart) ||
      (colon !== -1 && BODY_NOTICE.test(bodyPart))
    ) {
      // WhatsApp notice: never a message, never glued to the previous one
      systemLines.push(line);
      current = null;
      continue;
    }
    if (colon === -1) {
      // a date-like line with no sender colon: either a WhatsApp notice with
      // no sender ("added Sara" above caught that) or a quoted date inside a
      // message ("25/12/2026, 3:00 PM works?") — the latter continues the
      // current message, and before any message it is unclassifiable
      if (current) current.body += "\n" + line;
      else systemLines.push(line);
      continue;
    }

    const [, d1, d2, d3, cn, hh, mm, ss, ampm] = m;
    let day = parseInt(d1, 10);
    let month = parseInt(d2, 10);
    let year = parseInt(d3, 10);
    if (d1.length === 4) {
      // year-first date: 2026/11/4 is YYYY/MM/DD, not day-first
      year = day;
      day = parseInt(d3, 10);
    } else {
      // DD/MM/YY vs MM/DD/YY — Malaysian exports are DD/MM/YY
      // but iOS exports MM/DD/YY; one order for the whole chat, and only a
      // chat with evidence for both falls back to deciding line by line
      const lineIsDayFirst = orderPerLine ? !(month > 12) : chatIsDayFirst;
      if (!lineIsDayFirst) {
        const tmp = day; day = month; month = tmp;
      }
      if (year < 100) year += 2000;
      if (year > 2100) {
        year = parseInt(d1, 10);
        day = parseInt(d2, 10);
        month = parseInt(d3, 10);
      } else if (d3.length <= 2) {
        // ambiguous two-digit year order: d3 is the year, d1/d2 day-month (DD/MM for MY)
        year = yearHint >= 2000 && parseInt(d3, 10) > 20 ? parseInt(d3, 10) + 2000 : yearHint;
      }
    }
    let hour = parseInt(hh, 10);
    const ap = (ampm ?? "").toUpperCase();
    if (cn === "下午" || cn === "傍晚" || cn === "晚上" || ap === "PM") {
      if (hour < 12) hour += 12;
    } else if (cn === "中午") {
      // noon: 12:xx is already 12, 1:xx–4:xx are the afternoon
      if (hour >= 1 && hour <= 4) hour += 12;
    } else if ((cn || ap) && hour === 12) {
      hour = 0;
    }
    const sentAt = fromChatWallClock(year, month, day, hour, parseInt(mm, 10), ss ? parseInt(ss, 10) : 0);

    const senderName = senderPart.trim();
    if (!senders.includes(senderName)) senders.push(senderName);
    const isCreator = senderName.toLowerCase() === creatorName.trim().toLowerCase();
    current = { sender: isCreator ? "creator" : "client", sentAt, body: bodyPart };
    messages.push(current);
  }
  return { messages, systemLines, senders };
}

// a WeChat chat-record header's time line: 2026年06月05日 17:42 (year
// optional), or 2026-06-05 17:42 / 2026/06/05 17:42
const WECHAT_TIME =
  /^\s*(?:(\d{4})\s*[年/.\-]\s*)?(\d{1,2})\s*[月/.\-]\s*(\d{1,2})\s*日?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/;

/**
 * A forwarded WeChat chat record ("聊天记录"), as the ClawBot or a paste
 * gives it: every message starts with two lines, the sender's name and its
 * time ("2026年06月05日 17:42"), then the message text. A record she
 * forwarded on carries one more header pair in front of each message, her
 * own name and the forward time; that outer name is hers, so her messages
 * are the ones under the same name. Each message is one message, whatever
 * lines it has; a message repeated right after itself (the forward copy of
 * a file) is kept once. Fewer than two headers is not a record: empty.
 */
export function parseWeChatRecord(
  raw: string,
  creatorName: string,
  yearHint = new Date().getFullYear()
): { messages: ParsedMessage[]; senders: string[] } {
  const lines = raw.replace(/\r/g, "").split("\n").map((l) => l.replace(LEADING_MARKS, ""));
  const isTime = (i: number) => i < lines.length && WECHAT_TIME.test(lines[i]);
  const isHeader = (i: number) =>
    i + 1 < lines.length && lines[i].trim() !== "" && lines[i].trim().length <= 60 && !isTime(i) && isTime(i + 1);

  const headers: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (isHeader(i)) {
      headers.push(i);
      i += 1; // the time line belongs to this header
    }
  }
  const firstText = lines.findIndex((l) => l.trim() !== "");
  if (headers.length < 2 || headers[0] !== firstText) return { messages: [], senders: [] };

  const timeOf = (line: string): Date => {
    const m = line.match(WECHAT_TIME)!;
    const year = m[1] ? parseInt(m[1], 10) : yearHint;
    return fromChatWallClock(
      year,
      parseInt(m[2], 10),
      parseInt(m[3], 10),
      parseInt(m[4], 10),
      parseInt(m[5], 10),
      m[6] ? parseInt(m[6], 10) : 0
    );
  };

  type Block = { name: string; at: Date; body: string; outer: string | null };
  const blocks: Block[] = [];
  const outerNames: string[] = [];
  let outer: string | null = null;
  headers.forEach((h, k) => {
    const end = k + 1 < headers.length ? headers[k + 1] : lines.length;
    const body = lines.slice(h + 2, end).join("\n").replace(/^\s*\n/, "").trimEnd();
    const name = lines[h].trim();
    if (body.trim() === "") {
      // a header with nothing under it: the forward header of the next message
      outer = name;
      outerNames.push(name);
      return;
    }
    blocks.push({ name, at: timeOf(lines[h + 1]), body, outer });
    outer = null;
  });

  // her name: the forwarder's (the most common outer name), else the name given
  const counts = new Map<string, number>();
  for (const n of outerNames) counts.set(n, (counts.get(n) ?? 0) + 1);
  const forwarder = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const me = (forwarder ?? creatorName).trim().toLowerCase();

  const messages: ParsedMessage[] = [];
  const senders: string[] = [];
  for (const b of blocks) {
    const prev = messages[messages.length - 1];
    if (prev && prev.body.trim() === b.body.trim()) continue;
    if (!senders.includes(b.name)) senders.push(b.name);
    const isMe = b.name.toLowerCase() === me || b.name.toLowerCase() === creatorName.trim().toLowerCase();
    messages.push({ sender: isMe ? "creator" : "client", sentAt: b.at, body: b.body });
  }
  return { messages, senders };
}

/**
 * Plain-text fallback for chats without WhatsApp date lines (any other app,
 * or a client who pasted fragments). Each non-empty line becomes one message.
 * Lines starting with the creator's name (or a leading "Me:") are hers; the
 * rest are the client's. Timestamps are synthetic — order is preserved, the
 * clock just advances one minute per line so the timeline stays sorted.
 */
export function parsePlainText(
  raw: string,
  creatorName: string
): ParsedMessage[] {
  const lines = raw.replace(/\r/g, "").split("\n").filter((l) => l.trim());
  const creator = creatorName.trim().toLowerCase();
  const base = Date.now() - lines.length * 60_000;
  let prevSender: "creator" | "client" | null = null;
  return lines.map((line, i) => {
    // "Me: hello" or "Sara Tan: hello" at line start marks the sender;
    // otherwise a line continues the previous sender's message. A URL line
    // ("https://mei.my/ratecard") would otherwise read as sender "https", and
    // a would-be sender part with a "/" or no letters is not a name either —
    // such lines keep the previous sender with the whole line as the body.
    const m = line.match(/^(?:me|[^:]{1,40}?):\s*(.*)$/i);
    let sender: "creator" | "client";
    let body = line;
    const namedPart = m
      ? line.slice(0, line.length - (m[1]?.length ?? 0) - 1).replace(/:\s*$/, "").trim()
      : "";
    const isSenderLine =
      !!m &&
      !/^\d{1,2}[:/]/.test(line) &&
      !/^[a-z][a-z0-9+.-]*:\/\//i.test(line) &&
      !namedPart.includes("/") &&
      /[a-z]/i.test(namedPart);
    if (m && isSenderLine) {
      body = m[1];
      sender = namedPart.toLowerCase() === creator || namedPart.toLowerCase() === "me" ? "creator" : "client";
      prevSender = sender;
    } else {
      sender = prevSender ?? "client";
    }
    return {
      sender,
      sentAt: new Date(base + i * 60_000),
      body,
    };
  });
}

/**
 * Coverage check input: group messages by app and date so the deal page can
 * ask "which apps and dates are loaded, what is missing?"
 * Brands move between apps mid-deal — gaps in the timeline get flagged.
 */
export type CoverageGroup = { app: string; dates: string[]; count: number };

export function coverageSummary(
  messages: { sentAt: Date }[],
  app: string
): CoverageGroup {
  // the chat's calendar date (Malaysia zone), not the server's UTC date
  const dates = [...new Set(messages.map((m) => chatDate(m.sentAt)))].sort();
  return { app, dates, count: messages.length };
}

export type CoverageGap = { from: string; to: string; days: number };

/**
 * Find month-scale holes in a deal's timeline (no messages for > 14 days
 * inside an active deal), as data: the page words and dates them in the
 * chosen language.
 */
export function coverageGapList(dates: string[]): CoverageGap[] {
  const gaps: CoverageGap[] = [];
  for (let i = 1; i < dates.length; i++) {
    const prev = new Date(dates[i - 1]);
    const curr = new Date(dates[i]);
    const days = (curr.getTime() - prev.getTime()) / 86400000;
    if (days > 14) gaps.push({ from: dates[i - 1], to: dates[i], days: Math.round(days) });
  }
  return gaps;
}

/** The same holes as English lines (kept for API callers that read `gaps`). */
export function coverageGaps(dates: string[]): string[] {
  return coverageGapList(dates).map((g) => `${g.from} → ${g.to} (${g.days} days with no messages)`);
}

/**
 * Parse chat text the way the paste import does: WhatsApp export format
 * first, plain "Me:"/"Name:" lines as the fallback. Shared by the import
 * preview, prepareChat, and the inbox assign route, so a forwarded
 * WhatsApp-style chat keeps who said what wherever it enters.
 */
export function parseChatLikeImport(
  raw: string,
  creatorName: string
): { messages: ParsedMessage[]; senders: string[] } {
  const parsed = parseWhatsApp(raw, creatorName);
  if (parsed.messages.length === 0) {
    // a forwarded WeChat chat record: one message per sender header
    const record = parseWeChatRecord(raw, creatorName);
    if (record.messages.length > 0) return record;
    return { messages: parsePlainText(raw, creatorName), senders: [] };
  }
  return { messages: parsed.messages, senders: parsed.senders };
}

/**
 * All distinct speaker names in a WhatsApp-style export, in order of first
 * appearance. The import page shows them as one-tap choices for "which one
 * is you", so she never has to type her display name exactly right.
 */
export function listSenders(raw: string): string[] {
  // parseWhatsApp collects the sender names it sees; an impossible creator
  // name makes sure nobody is classified but every speaker is listed.
  return parseWhatsApp(raw, "\u0000never-matches").senders;
}
