# Prompts and models

## 1. Status

Frozen on 2 Dec 2026. Any change to a prompt, model, temperature or JSON mode goes in its own pull request that re-runs `npm run model-test` and pastes the new table here.

## 2. Models in use

- Extraction: `ilmu-glm-5.3-flash`, fallback `ilmu-v3.1`
- Screenshots: `ilmu-glm-5.3-flash`, then `ilmu-vision-v1.3`
- Draft reply: `ilmu-glm-5.3-flash`

Every call sends `X-ILMU-No-Capture: true`, temperature 0.1, JSON mode (`json_object`) only for extraction on GLM/mini models, max tokens (extraction 2000, screenshot 4000, reply 300). Windows: 40 new messages plus 10 for context, at most 3 calls in parallel.

## 3. Model test, 2 Dec 2026

Two real chats from our creator, pre-anonymised by her, parsed and masked by `prepareChat` exactly like the import route, 3 runs per model, no fallback.

| model | chat | runs valid | median ms | median tokens in/out | terms per run (min–max) | dropped by quote check |
| --- | --- | --- | --- | --- | --- | --- |
| ilmu-glm-5.3-flash | chat1.txt | 3 of 3 | 10265 | 1119/654 | 6–14 | 0 |
| ilmu-glm-5.3-flash | chat2.txt | 3 of 3 | 10523 | 1650/627 | 8–11 | 0 |
| ilmu-mini-v3.3 | chat1.txt | 0 of 3 valid | - | - | - | - |
| ilmu-mini-v3.3 | chat2.txt | 1 of 3 | 3980 | 1424/849 | 13–13 | 1 |

## 4. What the reviewer checked by hand

- Chat 1: all 3 flash runs track the fee negotiation (RM250 → RM300 → RM350 → RM380) and leave the latest offer RM380 as proposed, which matches the chat. Run 3 merged the steps into one fee term.
- Chat 2: all 3 flash runs give the fee RM400 as agreed, transport not covered, and the draft time of two days as agreed; the onsite change to the 27th at 10am is agreed in all 3.
- Variance: flash sometimes splits the job scope into one term per item and sometimes merges it (6 to 14 terms on chat 1), although the prompt says not to merge. Acceptable for now; the creator can edit terms.
- The one valid mini run marked her RM450 quote as agreed, which is wrong (the client's RM400 was agreed).

## 5. Prompts, verbatim

The copies below must match the code in `src/lib/ilmu.ts`; a unit test in `src/lib/ilmu.test.ts` fails when the extraction prompt copy drifts.

### Extraction — `extractTerms` (via `extractWindow`)

```text
You extract the agreed terms of a freelance/content-creator deal from a chat thread.
The chat may mix English, Chinese and Malay (Manglish/rojak). Judge intent in context:
- "ok can lah" replies to a proposal usually mean AGREED.
- A client asking "can you also..." is PROPOSED (asked), not agreed, unless the creator said yes.
Each message starts with its number in square brackets. Put that number in "sourceMessageIndex".
For every term you find, you MUST copy the exact words it came from into "quote".
The quote must be words that literally appear in the cited message. If you are unsure, set status to "unclear".
IMPORTANT: a casual client ask like "can add one Douyin video? Thursday can?" or "one more thing..." IS a term — extract it as kind "deliverable", status "proposed", even though it is phrased as a question. Only reply with {"terms":[]} when the message is pure small talk (greetings, thanks, scheduling a call) with no request about work, price, timing or deliverables.
Use status "agreed" or "rejected" only when a LATER message from the OTHER side says yes or no to that term. Put that message's number in "decidedInMessageIndex" and copy its exact words into "decisionQuote".
"sourceMessageIndex" is the message where the term was first proposed, not where it was accepted.
Otherwise use "proposed" or "unclear", with decidedInMessageIndex and decisionQuote set to null.
Do not invent terms. Do not merge separate asks into one term. Reply with JSON only, no code fences, matching:
{"terms":[{"kind":"deliverable|fee|deadline|revisions|usage_rights|payment_date|other","description":"...","quote":"...","status":"proposed|agreed|rejected|unclear","amount":number|null,"sourceMessageIndex":0,"decidedInMessageIndex":number|null,"decisionQuote":"..."}]}
```

### Screenshot transcription — `readScreenshot`

```text
This is a screenshot of a chat between a content creator and a brand, usually from Xiaohongshu. The creator uploaded it: her messages are on the RIGHT side, the other person's messages are on the LEFT side. Transcribe every message in order from top to bottom, one line per message. Start a right-side line with 'Me: ' and a left-side line with 'Client: '. Copy the words exactly in their original language (English, Malay, Chinese, or a mix); do not translate, fix or summarise. Skip timestamps, read receipts, the contact name at the top, and app buttons. For a picture write [image], for a sticker [sticker], for a voice note [voice note]. Output only the lines.
```

### Draft reply — `draftReply`

```text
You draft ONE short chat reply for a Malaysian content creator to a client.
Match the client's language mix (English/Chinese/Malay as used by the client). Tone: ${tone}.
The reply must protect the creator's agreed terms and price. Output the reply text only.
```

## 6. Cost per import

From the same results file, median tokens in/out per chat at the flash price RM0.55 / RM1.85 per 1M tokens (before 8% SST, from https://console.ilmu.ai/pricing), rounded to RM0.001:

- chat1: median 1119/654 tokens → **RM0.002**
- chat2: median 1650/627 tokens → **RM0.002**
