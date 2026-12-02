/**
 * Chat import parsers. WhatsApp .txt export and pasted text both come through
 * parseWhatsApp; screenshots go through the vision path in ilmu.ts.
 * Export formats differ slightly between iOS/Android and WhatsApp Business,
 * so the date-line regex accepts several separators.
 */

export type ParsedMessage = {
  sender: "creator" | "client";
  sentAt: Date;
  body: string;
};

const DATE_LINE =
  /^\[?(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{1,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?\]?\s*[-–]?\s*([^:]{1,60}?):\s*/;

// Chinese-locale export (WhatsApp/WeChat on a zh phone): [2026/11/30 上午10:24:26] 名字: 内容
const DATE_LINE_ZH =
  /^\[(\d{4})[/.\-年](\d{1,2})[/.\-月](\d{1,2})日?\s*(?:上午|下午|凌晨|傍晚)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\]\s*([^:]{1,60}?):\s*/;

// The creator's own WhatsApp display name is passed in by the importer UI;
// everything from her is "creator", everything else is "client".
export function parseWhatsApp(
  raw: string,
  creatorName: string,
  yearHint = new Date().getFullYear()
): { messages: ParsedMessage[]; systemLines: string[] } {
  const lines = raw.replace(/\r/g, "").split("\n");
  const messages: ParsedMessage[] = [];
  const systemLines: string[] = [];
  let current: ParsedMessage | null = null;

  for (const line of lines) {
    const m = line.match(DATE_LINE);
    if (!m) {
      // Chinese-locale export: [2026/11/30 上午10:24:26] 名字: 内容
      const zh = line.match(DATE_LINE_ZH);
      if (zh) {
        const [, y, mo, d, hh, mm, ss, sender] = zh;
        let hour = parseInt(hh, 10);
        // 上午/下午 in the matched line decides 12-hour conversion
        // (下午12:38 = 12:38, 下午2:08 = 14:08, 上午10:24 = 10:24)
        if (/下午|傍晚|晚上/.test(line) && hour < 12) hour += 12;
        const sentAt = new Date(
          parseInt(y, 10),
          parseInt(mo, 10) - 1,
          parseInt(d, 10),
          hour,
          parseInt(mm, 10),
          ss ? parseInt(ss, 10) : 0
        );
        const isCreator = sender.trim().toLowerCase() === creatorName.trim().toLowerCase();
        current = { sender: isCreator ? "creator" : "client", sentAt, body: line.slice(zh[0].length) };
        messages.push(current);
        continue;
      }
      // continuation of a multi-line message
      if (current) current.body += "\n" + line;
      else if (line.trim()) systemLines.push(line);
      continue;
    }
    const [, d1, d2, d3, hh, mm, ss, ampm, sender] = m;
    let day = parseInt(d1, 10);
    let month = parseInt(d2, 10);
    let year = parseInt(d3, 10);
    // DD/MM/YY vs MM/DD/YY vs YYYY/MM/DD — Malaysian exports are DD/MM/YY
    // but iOS exports MM/DD/YY; decide by which field can be a month
    if (month > 12) {
      // d2 was really the day (iOS exports MM/DD/YY)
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
    let hour = parseInt(hh, 10);
    if (ampm === "PM" && hour < 12) hour += 12;
    if (ampm === "AM" && hour === 12) hour = 0;
    const sentAt = new Date(year, month - 1, day, hour, parseInt(mm, 10), ss ? parseInt(ss, 10) : 0);

    const isCreator = sender.trim().toLowerCase() === creatorName.trim().toLowerCase();
    current = { sender: isCreator ? "creator" : "client", sentAt, body: line.slice(m[0].length) };
    messages.push(current);
  }
  return { messages, systemLines };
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
    // otherwise a line continues the previous sender's message.
    const m = line.match(/^(?:me|[^:]{1,40}?):\s*(.*)$/i);
    let sender: "creator" | "client";
    let body = line;
    if (m && !/^\d{1,2}[:/]/.test(line)) {
      body = m[1];
      const named = line.slice(0, line.length - (m[1]?.length ?? 0) - 1).replace(/:\s*$/, "").trim().toLowerCase();
      sender = named === creator || named === "me" ? "creator" : "client";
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
  const dates = [...new Set(messages.map((m) => m.sentAt.toISOString().slice(0, 10)))].sort();
  return { app, dates, count: messages.length };
}

/** Find month-scale holes in a deal's timeline (no messages for > 14 days inside an active deal). */
export function coverageGaps(dates: string[]): string[] {
  const gaps: string[] = [];
  for (let i = 1; i < dates.length; i++) {
    const prev = new Date(dates[i - 1]);
    const curr = new Date(dates[i]);
    const days = (curr.getTime() - prev.getTime()) / 86400000;
    if (days > 14) {
      gaps.push(`${dates[i - 1]} → ${dates[i]} (${Math.round(days)} days with no messages)`);
    }
  }
  return gaps;
}

/**
 * All distinct speaker names in a WhatsApp-style export, in order of first
 * appearance. The import page shows them as one-tap choices for "which one
 * is you", so she never has to type her display name exactly right.
 */
export function listSenders(raw: string): string[] {
  const names: string[] = [];
  for (const line of raw.replace(/\r/g, "").split("\n")) {
    const m =
      line.match(DATE_LINE_ZH)?.[7] ??
      line.match(DATE_LINE)?.[8] ??
      line.match(/^\[(\d{4})[/.\-年](\d{1,2})[/.\-月](\d{1,2})日?\s*(?:上午|下午|凌晨|傍晚)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\]\s*([^:]{1,60}?):\s*/)?.[7] ??
      null;
    if (m) {
      const name = m.trim();
      if (name && !names.includes(name)) names.push(name);
    }
  }
  return names;
}
