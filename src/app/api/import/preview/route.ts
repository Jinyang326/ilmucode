import { NextRequest, NextResponse } from "next/server";
import { parseWhatsApp, parsePlainText, parseWeChatRecord, listSenders } from "@/lib/chatImport";

/**
 * POST /api/import/preview
 * Dry-run of the parsing, no AI and no database: tells the import page how
 * many messages parsed, who the speakers are, and how the creator/client
 * split landed, so she can fix her display name BEFORE paying for extraction.
 */
export async function POST(req: NextRequest) {
  try {
    const { chatText, creatorName } = (await req.json()) as { chatText?: string; creatorName?: string };
    if (!chatText) {
      return NextResponse.json({ error: "chatText is required" }, { status: 400 });
    }

    let senders = listSenders(chatText);
    let parsed = parseWhatsApp(chatText, creatorName ?? "Me");
    if (parsed.messages.length === 0) {
      // a forwarded WeChat chat record: its header names are the speakers
      const record = parseWeChatRecord(chatText, creatorName ?? "Me");
      if (record.messages.length > 0) {
        parsed = { messages: record.messages, systemLines: [], senders: record.senders };
        senders = record.senders;
      } else {
        parsed = { messages: parsePlainText(chatText, creatorName ?? "Me"), systemLines: [], senders: [] };
      }
    }
    const messages = parsed.messages;
    const creatorCount = messages.filter((m) => m.sender === "creator").length;

    // one-sided chats almost always mean the display name did not match
    const oneSided = messages.length > 0 && (creatorCount === 0 || creatorCount === messages.length);

    return NextResponse.json({
      messageCount: messages.length,
      senderNames: senders,
      creatorCount,
      clientCount: messages.length - creatorCount,
      warning: oneSided
        ? "None of the messages were recognised as yours — pick your name from the list (or type it exactly as it appears in the chat). Otherwise the AI cannot see who agreed to what."
        : null,
    });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
