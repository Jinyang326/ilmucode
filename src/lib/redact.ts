/**
 * Masking runs in plain code before the AI sees anything. Masked:
 * - values of form-field lines whose label starts the line: name/address,
 *   bank, IC, contact (English, Malay and Chinese labels)
 * - Malaysian IC numbers, with or without dashes and spaces
 * - emails
 * - WhatsApp group invite links and wa.me / t.me links
 * - Malaysian mobile and landline numbers
 * - bank account numbers: 10-16 digits, solid or split into space/dash groups
 * - sender display names, via redactNames()
 * Prices (RM...), dates, times and other links stay so the ledger can use them.
 */

export type RedactionResult = { text: string; maskedCount: number };

type Rule = { pattern: RegExp; label: string };

// 1) form-field labels: the label at the start of a line picks the placeholder,
// and whatever follows the colon is a value that gets masked
const FORM_FIELDS: { labels: string[]; placeholder: string }[] = [
  { labels: ["full name", "nama penuh", "name", "nama", "姓名", "名字", "全名"], placeholder: "[NAME]" },
  { labels: ["shipping address", "delivery address", "address", "alamat", "收货地址", "邮寄地址", "地址"], placeholder: "[ADDRESS]" },
  {
    labels: ["bank account", "account number", "bank acc", "bank name", "bank no", "account no", "acc no", "银行户口", "银行账号", "银行", "户口", "账号", "bank"],
    placeholder: "[BANK]",
  },
  { labels: ["ic number", "ic no", "身份证号码", "mykad", "nric", "身份证", "ic"], placeholder: "[IC]" },
  { labels: ["contact number", "contact num", "contact no", "联系号码", "手机号码", "contact", "phone no", "phone", "tel", "电话", "hp"], placeholder: "[PHONE]" },
];

// optional "1." / "1)" / "-" / "•" / "*" numbering before the label; longest
// labels first so "bank account" wins over "bank"
const formPattern = (labels: string[]) => {
  const alt = [...labels].sort((a, b) => b.length - a.length).join("|");
  return new RegExp(
    "^(\\s*)((?:\\d{1,2}[.)]|[-*•])\\s*)?(" + alt + ")(\\s*\\([^)]*\\))?\\s*([：:])\\s*(.*)$",
    "i"
  );
};

const FORM_RULES = FORM_FIELDS.map((f) => ({ pattern: formPattern(f.labels), placeholder: f.placeholder }));

function maskFormLines(text: string): { text: string; maskedCount: number } {
  let maskedCount = 0;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const rule of FORM_RULES) {
      const m = line.match(rule.pattern);
      if (!m) continue;
      const value = m[6].trim();
      // already a placeholder: leave the line alone
      if (/^\[[^\]]*\]$/.test(value)) {
        lines[i] = line;
        break;
      }
      if (value) {
        maskedCount += 1;
        // ASCII colon keeps a space before the placeholder, full-width does not
        const space = m[5] === ":" ? " " : "";
        lines[i] = m[1] + (m[2] ?? "") + m[3] + (m[4] ?? "") + m[5] + space + rule.placeholder;
        break;
      }
      // nothing after the colon: the value is on the next line — mask that
      // line, unless it is empty, a form-label line itself, or a placeholder
      const next = lines[i + 1];
      if (next === undefined) break;
      const nextTrim = next.trim();
      if (!nextTrim || /^\[[^\]]*\]$/.test(nextTrim) || FORM_RULES.some((r) => r.pattern.test(next))) break;
      maskedCount += 1;
      lines[i + 1] = rule.placeholder;
      break;
    }
  }
  return { text: lines.join("\n"), maskedCount };
}

// 2) Malaysian IC: YYMMDD-XX-XXXX, with or without dashes/spaces; digit
// boundaries stop it eating longer numbers or phone prefixes
const IC: Rule = { pattern: /(?<!\d)\d{6}[-\s]?\d{2}[-\s]?\d{4}(?!\d)/g, label: "[IC]" };

// 3) email as before
const EMAIL: Rule = { pattern: /\b[\w.+-]+@[\w-]+\.[\w.-]{2,}\b/gi, label: "[EMAIL]" };

// 4) chat invite links; other links (maps, brand sites) are not matched
const LINK: Rule = {
  pattern: /(?<![\w.])(?:https?:\/\/)?(?:chat\.whatsapp\.com|wa\.me|t\.me)\/[A-Za-z0-9_+~-]+/g,
  label: "[LINK]",
};

// 5) mobile as before, plus landlines: 03-7956 1234, 04-123 4567, +60 3 ...
const PHONE: Rule = {
  pattern: /(\+?6?01\d[-\s]?\d{3,4}[-\s]?\d{4})|(\+?60[-\s]?\d{1,2}[-\s]?\d{3,4}[-\s]?\d{4})|\b0[3-9][-\s]?(?:\d{3,4}[-\s]?\d{4}|\d{7,8})\b|\b01\d[-\s]?\d{7,8}\b/g,
  label: "[PHONE]",
};

// 5b) numbers from outside Malaysia: "+" then a country code and digit groups
// joined by single spaces or dashes, 8–15 digits in total. Runs after PHONE so
// +60 numbers are already masked. Prices never look like this: "+RM150" has
// no digits after the "+", "+150 for one more story" is only 3 digits, and
// dates carry no "+".
const FOREIGN_PHONE_CANDIDATE = /(?<![\d+])\+\d{1,3}(?:[-\s]\d{2,4}){1,4}(?!\d)/g;

const isForeignPhone = (match: string): boolean => {
  const digits = match.replace(/\D/g, "");
  return digits.length >= 8 && digits.length <= 15;
};

// 6) bank: digit groups joined by single spaces/dashes (or one solid run);
// the checks run in the replace callback. RM prices are excluded, and a
// grouped candidate must look like an account number, not a date: first group
// 3+ digits, and at most one group shorter than 3 (dates split 25-11-2026 fail).
const BANK_CANDIDATE = /(?<!\brm\s?)(?<!\d)(?<!\d[- ])(?:(?:\d+[- ])+\d+|\d{10,16})(?!\d)/gi;

const isBankCandidate = (match: string): boolean => {
  const groups = match.split(/[- ]+/);
  const digits = match.replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 16) return false;
  if (groups.length === 1) return true;
  if (!/^\d{3,}$/.test(groups[0])) return false;
  return groups.filter((g) => g.length < 3).length <= 1;
};

const VALUE_RULES: Rule[] = [LINK, IC, EMAIL, PHONE];

export function redact(input: string): RedactionResult {
  const form = maskFormLines(input);
  let text = form.text;
  let maskedCount = form.maskedCount;
  for (const rule of VALUE_RULES) {
    text = text.replace(rule.pattern, () => {
      maskedCount += 1;
      return rule.label;
    });
  }
  text = text.replace(BANK_CANDIDATE, (match) => {
    if (!isBankCandidate(match)) return match;
    maskedCount += 1;
    return "[BANK]";
  });
  text = text.replace(FOREIGN_PHONE_CANDIDATE, (match) => {
    if (!isForeignPhone(match)) return match;
    maskedCount += 1;
    return "[PHONE]";
  });
  return { text, maskedCount };
}

const GENERIC_WORDS = new Set(["me", "client", "you", "我"]);

// honorifics and prefixes that are not the person's own name
const NON_NAME_WORDS = new Set(["mr", "mrs", "ms", "dr", "miss", "the", "team", "admin", "official"]);

/** Replace every exact occurrence of the given names with [NAME]. */
export function redactNames(text: string, names: string[]): RedactionResult {
  // longest first so "Tan Mei Ling" is masked before "Tan"
  const usable = [...new Set(names.map((n) => n.trim()))]
    .filter((n) => n.length >= 2 && !GENERIC_WORDS.has(n.toLowerCase()))
    .sort((a, b) => b.length - a.length);
  // "Sara Tan" also masks her first name: a person typing casually ("Sara
  // here") still gets masked. Only a Latin display name of two or more words
  // contributes one, and only if the word looks like a name, not a title.
  const firstWords = [
    ...new Set(
      usable
        .filter((n) => /^[A-Za-z][^\s]*(?:\s+[A-Za-z][^\s]*)+$/.test(n))
        .map((n) => n.split(/\s+/)[0])
        .filter((w) => w.length >= 3 && !NON_NAME_WORDS.has(w.toLowerCase()))
    ),
  ].filter((w) => !usable.includes(w));
  let out = text;
  let maskedCount = 0;
  for (const name of usable) {
    // a name with Latin letters only matches as a whole word, so "Tan" does
    // not eat "Tanjung"; scripts without spaces (Chinese etc.) match plainly
    const pattern = /[A-Za-z]/.test(name)
      ? new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(name)}(?![A-Za-z0-9])`, "g")
      : new RegExp(escapeRegExp(name), "g");
    const parts = out.split(pattern);
    if (parts.length > 1) {
      maskedCount += parts.length - 1;
      out = parts.join("[NAME]");
    }
  }
  for (const word of firstWords) {
    // case-sensitive as written: "Glow" masks, "glow" does not
    const pattern = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(word)}(?![A-Za-z0-9])`, "g");
    const parts = out.split(pattern);
    if (parts.length > 1) {
      maskedCount += parts.length - 1;
      out = parts.join("[NAME]");
    }
  }
  return { text: out, maskedCount };
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Redact every message body; returns new objects, never mutates the input. */
export function redactMessages<T extends { body: string }>(messages: T[]): T[] {
  return messages.map((m) => ({ ...m, body: redact(m.body).text }));
}
