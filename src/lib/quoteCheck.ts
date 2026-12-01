/**
 * Quote check: a ledger term is only trustworthy if its quoted words really
 * appear in the message it cites. Terms whose quote is not found are dropped.
 * Matching is tolerant of casual chat typography (punctuation, case, spacing)
 * but the words themselves must be present.
 */

export function normalizeForQuoteCheck(s: string): string {
  return s
    .toLowerCase()
    .replace(/[’'`]/g, "'")
    .replace(/[^\p{L}\p{N}']+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export type QuoteCheckResult = { ok: boolean; reason?: string };

/**
 * Check a quoted snippet against its source message.
 * - exact-ish match: the full normalized quote is a substring of the message
 * - fuzzy fallback: >= 80% of quote words appear in the message (typos in one word)
 * - very short quotes (<=2 words) require an exact word match, no fuzzy
 */
export function checkQuote(messageBody: string, quote: string): QuoteCheckResult {
  const msg = normalizeForQuoteCheck(messageBody);
  const q = normalizeForQuoteCheck(quote);
  if (!q) return { ok: false, reason: "empty quote" };
  if (msg.includes(q)) return { ok: true };

  const words = q.split(" ").filter(Boolean);
  if (words.length <= 2) {
    return { ok: false, reason: "short quote not found in message" };
  }
  const msgWords = new Set(msg.split(" "));
  const found = words.filter((w) => msgWords.has(w)).length;
  if (found / words.length >= 0.8) return { ok: true };
  return { ok: false, reason: `only ${found}/${words.length} quote words found` };
}

/**
 * Drop terms whose quote fails the check. Returns the kept terms and the
 * count dropped, so the UI can report how many lines were removed.
 */
export function filterTermsByQuote<T extends { quote: string }>(
  messageBody: string,
  terms: T[]
): { kept: T[]; dropped: number } {
  const kept = terms.filter((t) => checkQuote(messageBody, t.quote).ok);
  return { kept, dropped: terms.length - kept.length };
}
