/**
 * Redaction runs in plain code before the AI sees anything.
 * Phone numbers, emails, IC numbers and bank account numbers are masked.
 */

export type RedactionResult = { text: string; maskedCount: number };

type Rule = { pattern: RegExp; label: string };

// Malaysian IC: YYMMDD-XX-XXXX (also written without dashes)
const IC: Rule = { pattern: /\b\d{6}-?\d{2}-?\d{4}\b/g, label: "[IC]" };
// Mobile/landline: +60..., 011-..., 03-... etc.
const PHONE: Rule = {
  pattern: /(\+?6?01\d[-\s]?\d{3,4}[-\s]?\d{4})|(\+?60[-\s]?\d{1,2}[-\s]?\d{3,4}[-\s]?\d{4})|\b01\d[-\s]?\d{7,8}\b/g,
  label: "[PHONE]",
};
const EMAIL: Rule = { pattern: /\b[\w.+-]+@[\w-]+\.[\w.-]{2,}\b/gi, label: "[EMAIL]" };
// Bank: 10–16 consecutive digits not already part of an IC (checked by order of application)
const BANK: Rule = { pattern: /\b\d{10,16}\b/g, label: "[BANK]" };

const RULES: Rule[] = [IC, EMAIL, PHONE, BANK];

export function redact(input: string): RedactionResult {
  let text = input;
  let maskedCount = 0;
  for (const rule of RULES) {
    text = text.replace(rule.pattern, () => {
      maskedCount += 1;
      return rule.label;
    });
  }
  return { text, maskedCount };
}

/** Redact every message body; returns new objects, never mutates the input. */
export function redactMessages<T extends { body: string }>(messages: T[]): T[] {
  return messages.map((m) => ({ ...m, body: redact(m.body).text }));
}
