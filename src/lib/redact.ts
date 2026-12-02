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
  const lines = text.split("\n").map((line) => {
    for (const rule of FORM_RULES) {
      const m = line.match(rule.pattern);
      if (!m) continue;
      const value = m[6].trim();
      // nothing after the colon, or already a placeholder: leave the line alone
      if (!value || /^\[[^\]]*\]$/.test(value)) return line;
      maskedCount += 1;
      // ASCII colon keeps a space before the placeholder, full-width does not
      const space = m[5] === ":" ? " " : "";
      return m[1] + (m[2] ?? "") + m[3] + (m[4] ?? "") + m[5] + space + rule.placeholder;
    }
    return line;
  });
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

// 6) bank: digit groups joined by single spaces/dashes (or one solid run);
// the digit-count check runs in the replace callback. RM prices are excluded.
const BANK_CANDIDATE = /(?<!\brm\s?)(?<!\d)(?<!\d[- ])(?:(?:\d+[- ])+\d+|\d{10,16})(?!\d)/gi;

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
    const digits = match.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 16) return match;
    maskedCount += 1;
    return "[BANK]";
  });
  return { text, maskedCount };
}

const GENERIC_WORDS = new Set(["me", "client", "you", "我"]);

/** Replace every exact occurrence of the given names with [NAME]. */
export function redactNames(text: string, names: string[]): RedactionResult {
  // longest first so "Tan Mei Ling" is masked before "Tan"
  const usable = [...new Set(names.map((n) => n.trim()))]
    .filter((n) => n.length >= 2 && !GENERIC_WORDS.has(n.toLowerCase()))
    .sort((a, b) => b.length - a.length);
  let out = text;
  let maskedCount = 0;
  for (const name of usable) {
    const parts = out.split(name);
    if (parts.length > 1) {
      maskedCount += parts.length - 1;
      out = parts.join("[NAME]");
    }
  }
  return { text: out, maskedCount };
}

/** Redact every message body; returns new objects, never mutates the input. */
export function redactMessages<T extends { body: string }>(messages: T[]): T[] {
  return messages.map((m) => ({ ...m, body: redact(m.body).text }));
}
