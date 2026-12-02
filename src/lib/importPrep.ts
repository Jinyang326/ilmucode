/**
 * Shared parse-and-mask step of the import flow: the API route and the model
 * test harness both turn raw chat text into redacted messages through this,
 * so the model test measures the exact path the app uses.
 */

import { parseWhatsApp, parsePlainText } from "./chatImport";
import { redactMessages, redactNames } from "./redact";

export type PreparedChat = {
  /** Redacted messages, exactly as the import route builds them. */
  messages: ReturnType<typeof parseWhatsApp>["messages"];
  /** Senders found by the WhatsApp parser (empty for the plain-text fallback). */
  senders: string[];
  usedWhatsAppParser: boolean;
};

export function prepareChat(chatText: string, creatorName: string): PreparedChat {
  let parsed = parseWhatsApp(chatText, creatorName);
  // no WhatsApp date lines at all: treat the text as plain lines from any app
  const usedWhatsAppParser = parsed.messages.length > 0;
  if (!usedWhatsAppParser) {
    parsed = { messages: parsePlainText(chatText, creatorName), systemLines: [], senders: [] };
  }
  // redaction before the AI sees anything; sender display names too, but
  // only when the WhatsApp parser read the chat (the plain-text fallback
  // has no senders to mask)
  const messages = redactMessages(parsed.messages).map((m) =>
    usedWhatsAppParser ? { ...m, body: redactNames(m.body, parsed.senders).text } : m
  );
  return { messages, senders: parsed.senders, usedWhatsAppParser };
}
