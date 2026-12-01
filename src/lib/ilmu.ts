/**
 * ILMU API integration.
 * - One model call extracts terms and their status together (judging-driven refinement)
 * - ilmu-glm-5.3-flash is the primary model; ilmu-v3.1 is the fallback
 * - Every call sends X-ILMU-No-Capture so ILMU does not store chat text
 * - Output is JSON, validated with Zod, then quote-checked in code
 * - Limits: <= 50 messages per call; 60 req/min per model
 */

import { z } from "zod";
import { checkQuote } from "./quoteCheck";

export const MODEL_PRIMARY = process.env.ILMU_MODEL_PRIMARY ?? "ilmu-glm-5.3-flash";
export const MODEL_FALLBACK = process.env.ILMU_MODEL_FALLBACK ?? "ilmu-v3.1";
export const MAX_MESSAGES_PER_CALL = 50;

const ExtractionSchema = z.object({
  terms: z.array(
    z.object({
      kind: z.enum([
        "deliverable",
        "fee",
        "deadline",
        "revisions",
        "usage_rights",
        "payment_date",
        "other",
      ]),
      description: z.string().min(1),
      quote: z.string().min(1),
      status: z.enum(["proposed", "agreed", "rejected", "unclear"]),
      amount: z.number().nullable().optional(),
      sourceMessageIndex: z.number().int().nonnegative(),
    })
  ),
});

export type ExtractedTerm = z.infer<typeof ExtractionSchema>["terms"][number];

export type LedgerMessage = { index: number; sender: "creator" | "client"; body: string };

const EXTRACTION_SYSTEM_PROMPT = `You extract the agreed terms of a freelance/content-creator deal from a chat thread.
The chat may mix English, Chinese and Malay (Manglish/rojak). Judge intent in context:
- "ok can lah" replies to a proposal usually mean AGREED.
- A client asking "can you also..." is PROPOSED (asked), not agreed, unless the creator said yes.
For every term you find, you MUST copy the exact words it came from into "quote".
The quote must be words that literally appear in the cited message. If you are unsure, set status to "unclear".
Do not invent terms. Do not merge separate asks into one term. Reply with JSON only, no code fences, matching:
{"terms":[{"kind":"deliverable|fee|deadline|revisions|usage_rights|payment_date|other","description":"...","quote":"...","status":"proposed|agreed|rejected|unclear","amount":number|null,"sourceMessageIndex":0}]}`;

export type IlmuConfig = { apiKey: string; baseUrl: string };

export function getIlmuConfig(): IlmuConfig {
  const apiKey = process.env.ILMU_API_KEY;
  const baseUrl = process.env.ILMU_BASE_URL ?? "https://api.ilmu.my/v1";
  if (!apiKey) throw new Error("ILMU_API_KEY is not set");
  return { apiKey, baseUrl };
}

/** Strip code fences the model may add despite instructions. */
export function stripCodeFences(text: string): string {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  return (fenced ? fenced[1] : text).trim();
}

async function callIlmu(
  cfg: IlmuConfig,
  model: string,
  system: string,
  user: string,
  maxTokens = 2000
): Promise<string> {
  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.apiKey}`,
      "X-ILMU-No-Capture": "true",
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      temperature: 0.1,
      max_tokens: maxTokens,
    }),
    // extraction of a 50-message thread must fit the ~110s non-streaming budget
    signal: AbortSignal.timeout(110_000),
  });
  if (!res.ok) {
    throw new Error(`ILMU ${model} HTTP ${res.status}: ${await res.text()}`);
  }
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return data.choices?.[0]?.message?.content ?? "";
}

export type ExtractionResult = {
  terms: ExtractedTerm[];
  model: string;
  droppedByQuoteCheck: number;
};

/**
 * Extract terms from a thread. Messages must already be redacted.
 * Returns only terms that pass the quote check — a term whose quoted words
 * are not found in its cited message is dropped.
 */
export async function extractTerms(
  cfg: IlmuConfig,
  messages: LedgerMessage[]
): Promise<ExtractionResult> {
  if (messages.length > MAX_MESSAGES_PER_CALL) {
    throw new Error(`too many messages: ${messages.length} > ${MAX_MESSAGES_PER_CALL}`);
  }
  const thread = messages
    .map((m) => `[${m.index}] ${m.sender === "creator" ? "CREATOR" : "CLIENT"}: ${m.body}`)
    .join("\n");

  let model = MODEL_PRIMARY;
  let raw = await callIlmu(cfg, model, EXTRACTION_SYSTEM_PROMPT, thread);
  let parsed = ExtractionSchema.safeParse(JSON.parse(stripCodeFences(raw)));
  if (!parsed.success) {
    // one retry on the fallback model, per the proposal
    model = MODEL_FALLBACK;
    raw = await callIlmu(cfg, model, EXTRACTION_SYSTEM_PROMPT, thread);
    parsed = ExtractionSchema.safeParse(JSON.parse(stripCodeFences(raw)));
  }
  if (!parsed.success) {
    throw new Error(`extraction output failed schema validation: ${parsed.error.message}`);
  }

  const kept = parsed.data.terms.filter((t) => {
    const msg = messages[t.sourceMessageIndex];
    return msg ? checkQuote(msg.body, t.quote).ok : false;
  });
  return {
    terms: kept,
    model,
    droppedByQuoteCheck: parsed.data.terms.length - kept.length,
  };
}

/** Read a chat screenshot (Xiaohongshu has no export). Flash first, vision fallback. */
export async function readScreenshot(
  cfg: IlmuConfig,
  base64Image: string,
  mimeType: string
): Promise<string> {
  const models = [MODEL_PRIMARY, "ilmu-vision-v1.3"];
  let lastErr: Error | null = null;
  for (const model of models) {
    try {
      return await callIlmu(
        cfg,
        model,
        "Transcribe every message in this chat screenshot. Output lines in the form 'SENDER: text' in chat order. Output text only.",
        [
          { type: "text", text: "Transcribe this chat screenshot." },
          { type: "image_url", image_url: { url: `data:${mimeType};base64,${base64Image}` } },
        ] as unknown as string,
        4000
      );
    } catch (e) {
      lastErr = e as Error;
    }
  }
  throw lastErr ?? new Error("screenshot reading failed");
}

/** Draft one reply in the client's language mix. First feature to cut if time runs out. */
export async function draftReply(
  cfg: IlmuConfig,
  clientMessage: string,
  context: string,
  tone: "polite" | "firm" | "neutral"
): Promise<string> {
  const system = `You draft ONE short chat reply for a Malaysian content creator to a client.
Match the client's language mix (English/Chinese/Malay as used by the client). Tone: ${tone}.
The reply must protect the creator's agreed terms and price. Output the reply text only.`;
  return (await callIlmu(cfg, MODEL_PRIMARY, system, `Client message: ${clientMessage}\n\nDeal context:\n${context}`, 300)).trim();
}
