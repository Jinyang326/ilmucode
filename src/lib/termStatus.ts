/**
 * Term status settling: the model may mark a term "agreed" or "rejected", but
 * that only counts when the decision is proven by a later message — the very
 * message the model cites — from the other side, or from the same side right
 * after the other side spoke in between. The cited words must also read like
 * a decision: a question, filler or a masked value never settles a term.
 * Otherwise the term falls back to "proposed". This runs after the quote
 * check, in code, so the ledger never records an agreement the chat does not
 * back up.
 */

import type { ExtractedTerm, LedgerMessage } from "./ilmu";
import { checkQuote } from "./quoteCheck";
import { sameThing } from "./termDedupe";

/**
 * Settle one term's status against the messages of the window it came from.
 * Never changes any field other than status, decidedInMessageIndex and
 * decisionQuote.
 */
export function settleStatus(term: ExtractedTerm, messagesByIndex: Map<number, LedgerMessage>): ExtractedTerm {
  if (term.status !== "agreed" && term.status !== "rejected") {
    return { ...term, decidedInMessageIndex: null, decisionQuote: null };
  }
  const decision = term.decidedInMessageIndex ?? null;
  const decidedMsg = decision !== null ? messagesByIndex.get(decision) : undefined;
  const sourceMsg = messagesByIndex.get(term.sourceMessageIndex);
  const quote = term.decisionQuote ?? null;
  // a decision from the other side counts; a same-side one only right after
  // the other side spoke in between — client asks [0], creator prices [1],
  // client approves [2] agrees, but 20 messages later it is not proof
  const crossSide = decidedMsg !== undefined && sourceMsg !== undefined && decidedMsg.sender !== sourceMsg.sender;
  const otherSideSpokeBetween =
    decision !== null &&
    sourceMsg !== undefined &&
    [...messagesByIndex.entries()].some(
      ([idx, m]) => idx > term.sourceMessageIndex && idx < decision && m.sender !== sourceMsg.sender
    );
  const valid =
    decision !== null &&
    decidedMsg !== undefined &&
    sourceMsg !== undefined &&
    quote !== null &&
    decision > term.sourceMessageIndex &&
    (crossSide || (otherSideSpokeBetween && decision - term.sourceMessageIndex <= 4)) &&
    isDecisionQuote(quote) &&
    checkQuote(decidedMsg.body, quote).ok;
  if (!valid) return { ...term, status: "proposed", decidedInMessageIndex: null, decisionQuote: null };
  return term;
}

/**
 * Rojak consent phrases (measured drift: "included ya" confirmed the revision
 * term in 2 of 3 runs because the model did not always cite it). A short
 * reply from the OTHER side, right after the proposal, holding one of these
 * clear consents, is code-level proof of agreement — the same standard the
 * evidence chain applies, with the dictionary finding the quote the model
 * missed. Phrases that do not mean yes (收到, bare 行, deal, sure, confirm...)
 * are measured too weak to settle anything and stay out.
 */
const CONSENT_PHRASES = [
  "ok can", "ok ok", "okie", "okay", "okey",
  "可以的", "好的", "好的好的", "好滴", "没问题", "好呀", "好哦", "可以",
  "can one", "can lah", "can la",
];

/** Reject phrases from the other side. A negated consent is a reject too. */
const REJECT_PHRASES = [
  "不行", "不可以", "不好", "not ok", "cannot", "can't",
  "不用了", "算了", "不要", "没办法", "no thanks", "skip",
];

/** A negation right before a consent phrase cancels it ("not sure", "no deal"). */
const NEGATIONS = ["not sure", "不确定", "no deal", "not approved", "not confirmed", "not agreed"];

/**
 * Confirm phrases for the ask-price-confirm rule only: a consent phrase, or
 * an explicit "approved"/"confirmed"/"deal"/"agreed" from the proposer after
 * the other side accepted her price ("noted, RM300 for 10 photos approved").
 * The dictionary's direct-reply settle still uses CONSENT_PHRASES alone.
 */
const CONFIRM_PHRASES = [
  ...CONSENT_PHRASES,
  "approved", "confirmed", "confirm", "deal", "agreed",
];

/** Yes/no words a question's lead-in may hold: the consent and reject phrases plus plain answers. */
const YES_NO_PHRASES = [
  ...CONSENT_PHRASES,
  ...REJECT_PHRASES,
  "sure", "yes", "yeah", "yup", "deal", "confirm", "confirmed", "approved",
  "agreed", "boleh", "tak boleh", "no", "cannot",
];

/** Filler replies that acknowledge without deciding. */
const FILLER_PHRASES = [
  "haha", "hahaha", "hehe", "lol", "lmao", "brb", "noted", "ok noted",
  "got it", "thanks", "thank you", "thanks for the update", "eating now",
  "wait", "hmm", "hmmm", "收到", "哈哈", "等等",
];

/** Filler openers: the reply defers ("let me check my calendar first"), it does not decide. */
const FILLER_PREFIXES = ["let me ", "i'll check", "will check"];

function messageHoldsPhrase(body: string, phrases: string[]): string | null {
  const lower = body.toLowerCase();
  for (const p of phrases) {
    // word-boundary-ish match for english, substring for chinese
    const re = /[a-z]/.test(p) ? new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`) : null;
    if (re ? re.test(lower) : lower.includes(p)) return p;
  }
  return null;
}

/** A question is never a decision: ? / ？ / 吗 / 呢 / "can or not". */
function isQuestion(body: string): boolean {
  return /[?？]\s*$/.test(body.trim()) || body.includes("吗") || body.includes("呢") || /can or not/i.test(body);
}

/**
 * Does a decision quote read like a decision? Measured drift: a question
 * ("大概会拍到什么时间呢"), a masked value ("[PHONE]"), "haha", "got it" and
 * "let me check my calendar first" were all cited as proof a term was agreed.
 * A quote that is only placeholders, emoji and punctuation proves nothing —
 * except that a 👍 👌 ✅ or 🙆 is a yes on its own. Filler never decides. A
 * question decides only when the text before its final sentence says yes or
 * no ("sure. payment by 20 Dec fine?" does; "Friday or Saturday?" does not).
 */
export function isDecisionQuote(quote: string): boolean {
  if (/[👍👌✅🙆]/u.test(quote)) return true;
  const norm = quote
    .replace(/\[[^\]]*\]/g, " ") // masked values like [PHONE]
    .replace(/\p{Extended_Pictographic}/gu, " ")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}']+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
  if (!norm) return false;
  if (isFillerQuote(norm)) return false;
  if (FILLER_PREFIXES.some((p) => norm.startsWith(p))) return false;
  if (isQuestion(quote)) return messageHoldsPhrase(textBeforeQuestion(quote), YES_NO_PHRASES) !== null;
  return true;
}

/** True when nothing but filler phrases is left after removing them all. */
function isFillerQuote(norm: string): boolean {
  let rest = norm;
  // longest first so "thanks for the update" goes before "thanks"
  for (const f of [...FILLER_PHRASES].sort((a, b) => b.length - a.length)) {
    rest = rest.split(f).join(" ");
  }
  return rest.replace(/\s+/g, " ").trim() === "";
}

/** The text before the question's final sentence: "sure. payment by 20 Dec fine?" -> "sure.". */
function textBeforeQuestion(quote: string): string {
  const stripped = quote.trimEnd().replace(/[?？]+$/, "");
  const separators = [...stripped.matchAll(/[.!?,;\n！？；，]/g)];
  const last = separators[separators.length - 1];
  return last ? stripped.slice(0, (last.index ?? 0) + 1) : "";
}

/** Negation before a consent cancels it. */
function hasNegation(body: string): boolean {
  return messageHoldsPhrase(body, NEGATIONS) !== null;
}

/** RM amounts in a message, e.g. "RM350", "RM 380.50", "RM1,200", "RM1.2k". */
const RM_AMOUNT = /rm\s?(\d+(?:[.,]\d+)?k?)/gi;

/** A standalone k-form anywhere in the text, e.g. "1.2k" or "2k" without the RM prefix. */
const BARE_K = /(^|[^\w.])(\d+(?:[.,]\d+)?k)([^\w.]|$)/gi;

/** A percent right after a number ("10%", "10 %", "10 percent") makes it a rate, never a fee amount. */
function followedByPercent(quote: string, numberEnd: number): boolean {
  return /^\s?(%|percent\b)/i.test(quote.slice(numberEnd));
}

/** The ways a number may be written in a rojak quote: 1200, 1,200, 1.2k, 1,2k. */
function numberVariants(amount: number): string[] {
  const variants = new Set<string>([String(amount)]);
  if (amount >= 1000) {
    const k = amount / 1000;
    variants.add(`${k}k`);
    // 1.2k and 1.5k; a whole thousand may also read "2k"
    if (Number.isInteger(k)) variants.add(`${k},0k`);
  }
  if (Number.isInteger(amount) && amount >= 1000) {
    const s = String(amount);
    variants.add(`${s.slice(0, -3)},${s.slice(-3)}`);
    const k = amount / 1000;
    variants.add(`${k}k`.replace(".0k", "k"));
  }
  return [...variants];
}

/** The model's amount as a standalone number in the quote, in any rojak spelling. */
function quoteHoldsBareNumber(quote: string, amount: number): boolean {
  for (const v of numberVariants(amount)) {
    const escaped = v.replace(/[.,]/g, (ch) => `[${ch}]`);
    // leading boundary: a letter may come before the number (the RM prefix,
    // "RM380" names 380), but a digit, "." or "," may not ("1,380" does not
    // name 380); trailing: no digit, letter, "." or "," may follow
    const re = new RegExp(`(^|[^\\d.,])${escaped}([^\\w.,]|$)`, "g");
    for (const m of quote.matchAll(re)) {
      const numberEnd = (m.index ?? 0) + m[1].length + v.length;
      // "10% commission on sales" does not name a fee of 10
      if (!followedByPercent(quote, numberEnd)) return true;
    }
  }
  return false;
}

/** Parse one RM_AMOUNT capture into its number: "1,200" -> 1200, "1.2k" -> 1200. */
function parseRmCapture(raw: string): number {
  const body = raw.replace(/^rm\s?/i, "");
  const kMatch = body.match(/^(\d+(?:[.,]\d+)?)k$/i);
  if (kMatch) return Math.round(Number(kMatch[1].replace(",", ".")) * 1000);
  return Number(body.replace(/,/g, ""));
}

/** Unit words that make a number a count ("2 videos"), never a price. */
const UNIT_WORDS = [
  "video", "videos", "photo", "photos", "post", "posts", "story", "stories", "reel", "reels",
  "day", "days", "week", "weeks", "month", "months", "year", "years", "hour", "hours",
  "hr", "hrs", "min", "mins", "minute", "minutes", "round", "rounds", "pcs", "x",
];

/** Month names, long and short, that make a number a date ("12 Dec", "Dec 12"). */
const MONTH_WORDS = [
  "jan", "january", "feb", "february", "mar", "march", "apr", "april", "may", "jun", "june",
  "jul", "july", "aug", "august", "sep", "sept", "september", "oct", "october", "nov",
  "november", "dec", "december",
];

const UNIT_AFTER = new RegExp(`^\\s?(${UNIT_WORDS.join("|")})\\b`, "i");
const MONTH_AFTER = new RegExp(`^\\s?(${MONTH_WORDS.join("|")})\\b`, "i");
const MONTH_BEFORE = new RegExp(`\\b(${MONTH_WORDS.join("|")})\\s?$`, "i");

/**
 * The standalone price numbers of a quote that holds no RM and no k-form
 * amount ("can do 1,500 for 2 videos"): a number with a thousands separator
 * or >= 100 that is not a percent, a date ("25/12", "12 Dec", "Dec 12",
 * "2026-12-25"), a time ("10:30", "3pm"), a year 1990-2035 without a comma,
 * a unit count ("2 videos") or a run of 8+ digits. Two or more candidates
 * leave the amount ambiguous, so none is used.
 */
function barePriceCandidates(quote: string): number[] {
  const out: number[] = [];
  for (const m of quote.matchAll(/\d+(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g)) {
    const raw = m[0];
    const start = m.index ?? 0;
    const end = start + raw.length;
    if (followedByPercent(quote, end)) continue;
    // a letter glues the number to a word ("h264", "380能吗"), it is not standalone
    if (/[\p{L}]$/u.test(quote.slice(0, start)) || /^[\p{L}]/u.test(quote.slice(end))) continue;
    const value = Number(raw.replace(/,/g, ""));
    const hasSeparator = /,\d{3}/.test(raw);
    if (!hasSeparator && value < 100) continue;
    if (raw.replace(/[.,]/g, "").length >= 8) continue; // an id or a timestamp
    if (!hasSeparator && Number.isInteger(value) && value >= 1990 && value <= 2035) continue;
    if (/^\s?(am|pm)\b/i.test(quote.slice(end))) continue;
    if (UNIT_AFTER.test(quote.slice(end))) continue;
    if (MONTH_AFTER.test(quote.slice(end))) continue;
    if (MONTH_BEFORE.test(quote.slice(0, start))) continue;
    // a date or time separator with a digit on its other side ("25/12", "25-12-2026", "10:30")
    if (/^[:/\-.]\d/.test(quote.slice(end)) || /\d[:/\-.]$/.test(quote.slice(0, start))) continue;
    out.push(value);
  }
  return out;
}

/**
 * Amount from the quote (measured drift: one run labelled a fee "RM300" with
 * amount 380; another lost 380 and 400 because the quote named them without
 * the "RM" prefix — "380能吗？", "如果能抬到400的话"; thousands separators and
 * k spellings ("RM1,200", "1.2k") also appear; a price written with no RM at
 * all ("can do 1,500 for 2 videos") was dropped completely). After
 * extraction, a fee term's amount only counts when that number appears in
 * its quote, with or without the RM prefix, in any of its rojak spellings —
 * a number directly followed by "%" or "percent" is a rate, never an amount.
 * Otherwise the single amount the quote holds is used: RM-prefixed, a
 * standalone k-form, or, when the quote holds neither, its one standalone
 * price number; a quote with none or several leaves it unset.
 */
export function amountFromQuote(amount: number | null | undefined, quote: string): number | null {
  if (amount != null && quoteHoldsBareNumber(quote, amount)) return amount;
  const rmMatches = [...quote.matchAll(RM_AMOUNT)];
  const nums: string[] = [];
  for (const m of rmMatches) {
    if (!followedByPercent(quote, (m.index ?? 0) + m[0].length)) nums.push(m[0]);
  }
  // a standalone k-form counts only when it is not already inside an RM amount
  for (const m of quote.matchAll(BARE_K)) {
    const inside = rmMatches.some((r) => (r.index ?? 0) <= (m.index ?? 0) && (m.index ?? 0) < (r.index ?? 0) + r[0].length);
    if (inside) continue;
    if (followedByPercent(quote, (m.index ?? 0) + m[1].length + m[2].length)) continue;
    nums.push(m[2]);
  }
  if (nums.length === 1) return parseRmCapture(nums[0]);
  if (nums.length === 0) {
    const bare = barePriceCandidates(quote);
    if (bare.length === 1) return bare[0];
  }
  return null;
}

/**
 * Does a chat message hold a price: an RM amount, a k-form ("1.3k"), or a
 * thousands-separated number ("1,500")? A window whose messages hold a price
 * but whose extraction names no fee gets one more model call.
 */
export function messageHoldsPrice(body: string): boolean {
  return (
    /\brm\s?\d/i.test(body) ||
    /(^|[^\w.])\d+(?:[.,]\d+)?k([^\w.]|$)/i.test(body) ||
    /\d,\d{3}(?!\d)/.test(body)
  );
}

/**
 * The prices a decision quote names, in any rojak spelling: RM amounts,
 * standalone k-forms and thousands-separated numbers ("ok can 1.3k" -> 1300).
 * Numbers with no price marker and no separator are not read — the reply may
 * legitimately name counts, dates or halves ("2 videos", "by 20 Dec", "50%
 * deposit"), and only the explicit price spellings prove the yes was for
 * another price.
 */
function pricesInQuote(quote: string): number[] {
  const out: number[] = [];
  const rmMatches = [...quote.matchAll(RM_AMOUNT)];
  for (const m of rmMatches) {
    if (!followedByPercent(quote, (m.index ?? 0) + m[0].length)) out.push(parseRmCapture(m[0]));
  }
  for (const m of quote.matchAll(BARE_K)) {
    const inside = rmMatches.some((r) => (r.index ?? 0) <= (m.index ?? 0) && (m.index ?? 0) < (r.index ?? 0) + r[0].length);
    if (inside) continue;
    if (followedByPercent(quote, (m.index ?? 0) + m[1].length + m[2].length)) continue;
    out.push(parseRmCapture(m[2]));
  }
  for (const m of quote.matchAll(/\d+(?:,\d{3})+(?:\.\d+)?/g)) {
    if (followedByPercent(quote, (m.index ?? 0) + m[0].length)) continue;
    out.push(Number(m[0].replace(/,/g, "")));
  }
  return out;
}

/**
 * Did a fee get agreed by a reply that names a DIFFERENT price (measured
 * case10 run 2: RM1,500 came back agreed with the decision quote "ok can
 * 1.3k" — the yes was for RM1,300)? True when the decision quote names a
 * price (RM amount, k-form or thousands-separated number) and none of the
 * named prices equals the fee's amount. A decision quote with no price is
 * never "other price": a plain yes settles the fee it answers.
 */
export function decisionNamesOtherPrice(amount: number | null | undefined, decisionQuote: string): boolean {
  if (amount == null) return false;
  const prices = pricesInQuote(decisionQuote);
  if (prices.length === 0) return false;
  return prices.every((p) => p !== amount);
}

/**
 * Dictionary settle: after the evidence-chain settle, an undecided term gets
 * one more deterministic chance — the other side's DIRECT reply right after
 * the proposal (their messages up to the proposer's next message, not any
 * later text in the window), when it clearly says yes or no. Questions never
 * decide, negated consents reject, and a superseded offer of the same kind
 * (a later fee/deadline/payment_date in the same extraction) is never agreed.
 * Ask-price-confirm: for a non-fee term, a direct reply that holds a price
 * (no reject, no consent) is settled by the PROPOSER's own confirm ("ok can",
 * "approved") in her next messages, up to 4 indexes on and before the other
 * side speaks again — a fee is never settled this way.
 */
export function settleWithDictionary(
  terms: ExtractedTerm[],
  messagesByIndex: Map<number, LedgerMessage>
): ExtractedTerm[] {
  // superseded offers: a fee is one negotiation line (a later fee offer in the
  // same extraction stops the older one being agreed); deadline and
  // payment_date supersede only a later offer of the SAME thing (onsite 25 Nov
  // then onsite 27 Nov), never a different deadline like the posting date
  const superseded = new Set<ExtractedTerm>();
  for (const t of terms) {
    if (t.kind !== "fee" && t.kind !== "deadline" && t.kind !== "payment_date") continue;
    const hasLater = terms.some(
      (other) =>
        other !== t &&
        other.kind === t.kind &&
        other.sourceMessageIndex > t.sourceMessageIndex &&
        (t.kind === "fee" || sameThing(t.description, other.description))
    );
    if (hasLater) superseded.add(t);
  }
  return terms.map((term) => {
    if (term.status !== "proposed" && term.status !== "unclear") return term;
    if (superseded.has(term)) return term;
    const sourceMsg = messagesByIndex.get(term.sourceMessageIndex);
    if (!sourceMsg) return term;
    // the other side's direct reply: their messages up to the proposer's
    // next message, not any later text in the window
    const replies: [number, LedgerMessage][] = [];
    for (const [idx, msg] of [...messagesByIndex.entries()].sort((a, b) => a[0] - b[0])) {
      if (idx <= term.sourceMessageIndex) continue;
      if (msg.sender === sourceMsg.sender) break; // proposer spoke again: the reply window closed
      replies.push([idx, msg]);
    }
    for (const [idx, msg] of replies) {
      if (isQuestion(msg.body)) continue;
      // rejects are checked before consents, so an ambiguous both-ways reply counts as a no
      const reject = messageHoldsPhrase(msg.body, REJECT_PHRASES);
      if (reject) {
        return { ...term, status: "rejected", decidedInMessageIndex: idx, decisionQuote: reject };
      }
      const consent = messageHoldsPhrase(msg.body, CONSENT_PHRASES);
      // a negation before a consent cancels it ("not sure, ok can"): no decision here
      if (consent && !hasNegation(msg.body)) {
        return { ...term, status: "agreed", decidedInMessageIndex: idx, decisionQuote: consent };
      }
    }
    // ask-price-confirm (measured case06: "can you also shoot 10 extra
    // photos?" -> "photos extra RM300" -> "noted, RM300 for 10 photos
    // approved"): the direct reply is a price, not a yes, and the proposer
    // herself confirms soon after. A fee is never settled here — a
    // counter-price is a new fee line, so "1 reel RM300?" -> "RM500" -> "ok"
    // must not agree the RM300.
    if (
      term.kind !== "fee" &&
      replies.length > 0 &&
      replies.some(([, m]) => messageHoldsPrice(m.body)) &&
      !replies.some(([, m]) => messageHoldsPhrase(m.body, REJECT_PHRASES)) &&
      !replies.some(([, m]) => messageHoldsPhrase(m.body, CONSENT_PHRASES))
    ) {
      // the proposer's next messages, after the reply window closed (so from
      // the message after her last reply), up to the other side's next message
      const afterReplies = replies[replies.length - 1][0];
      for (const [idx, msg] of [...messagesByIndex.entries()].sort((a, b) => a[0] - b[0])) {
        if (idx <= afterReplies || idx > term.sourceMessageIndex + 4) continue;
        if (msg.sender !== sourceMsg.sender) break; // the other side spoke again: the confirm window closed
        if (isQuestion(msg.body)) continue;
        const confirm = messageHoldsPhrase(msg.body, CONFIRM_PHRASES);
        if (confirm && !hasNegation(msg.body)) {
          return { ...term, status: "agreed", decidedInMessageIndex: idx, decisionQuote: confirm };
        }
      }
    }
    return term;
  });
}
