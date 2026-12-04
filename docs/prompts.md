# Prompts and models

## 1. Status

Frozen on 2 Dec 2026. Any change to a prompt, model, temperature or JSON mode goes in its own pull request that re-runs `npm run model-test` and pastes the new table here.

Changed on 5 Dec 2026, after the 2 Dec freeze: the extraction prompt now carries the package-price and add-on fee rules (every price is its own fee term, even inside a package line; a price for something extra on top of the main fee is `"addon": true`; amounts written without RM still go in "amount"; a commission percentage has amount null; "worth RM199" is not a fee). Found by the edge-case model test on 4 Dec: "1 reel + 2 stories for RM800" put the amount on a deliverable with no fee term (3 of 3 flash runs), and an agreed "extra story RM150" replaced the campaign price instead of adding to it. The schema gained `addon: z.boolean().optional()` (default false), stored in migration 0009. The model test is re-run separately for this pull request.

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

## 3b. Model test, 3 Dec 2026 (after the code fixes)

Run once on the current code (`MODEL_TEST_MODELS=ilmu-glm-5.3-flash MODEL_TEST_RUNS=3 npm run model-test`), same two chats plus the two unscored ones, 3 runs, no fallback. Scored against `.realchats/expected.json` (hand-checked answers, local only).

| model | chat | run | ok | ms | tokens in/out | terms | dropped | score |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| ilmu-glm-5.3-flash | chat1.txt | 1 | ok | 14306 | 1119/899 | 13 | 1 | 8/9 (has/any) |
| ilmu-glm-5.3-flash | chat1.txt | 2 | ok | 14520 | 1119/887 | 13 | 0 | 9/9 |
| ilmu-glm-5.3-flash | chat1.txt | 3 | ok | 12744 | 1119/805 | 13 | 0 | 8/9 (current/fee) |
| ilmu-glm-5.3-flash | chat2.txt | 1 | ok | 11304 | 1650/720 | 11 | 0 | 6/7 (has/any) |
| ilmu-glm-5.3-flash | chat2.txt | 2 | ok | 13109 | 1650/862 | 13 | 0 | 7/7 |
| ilmu-glm-5.3-flash | chat2.txt | 3 | ok | 7848 | 1650/503 | 8 | 0 | 5/7 (has/fee, has/any) |

chat1's fee rows per run (amount and status; every amount now matches its own quote after the 3 Dec fixes):

- run 1: 250 rejected · 300 rejected · 350 unclear · 400 rejected · 380 proposed
- run 2: 250 rejected · 300 unclear · 400 rejected · 350 rejected · 380 proposed
- run 3: 250 rejected · 350 proposed · (no amount) rejected · 380 unclear

The other two chats (kapso-negotiation.txt, xiaoyou-glow.txt) ran 3/3 ok each with 3–4 and 6–7 terms per run; they have no hand-checked expected file yet.

## 4. What the reviewer checked by hand

- Chat 1: all 3 flash runs track the fee negotiation (RM250 → RM300 → RM350 → RM380) and leave the latest offer RM380 as proposed, which matches the chat. Run 3 merged the steps into one fee term — that merge came from `dedupeTerms` in code, not the model, and was fixed on 3 Dec (fee rows with different amounts never merge).
- Chat 2: all 3 flash runs give the fee RM400 as agreed, transport not covered, and the draft time of two days as agreed; the onsite change to the 27th at 10am is agreed in all 3.
- Variance: flash sometimes splits the job scope into one term per item and sometimes merges it (6 to 14 terms on chat 1), although the prompt says not to merge. Acceptable for now; the creator can edit terms.
- The one valid mini run marked her RM450 quote as agreed, which is wrong (the client's RM400 was agreed).

## 4b. Code after the model

Deterministic code runs after every extraction, in this order:

- Quote check (`checkQuote`): a term whose quoted words do not appear in its cited message is dropped.
- `settleStatus`: the model's agreed/rejected only counts when the decision is a later message from the other side that really holds the cited quote; otherwise the term falls back to proposed.
- `settleWithDictionary`: an undecided term is settled by the other side's direct reply right after the proposal — a clear rojak consent (ok can, 可以的, 好的...) or a rejection; questions and negated consents never decide, and a superseded offer of the same line is never upgraded.
- `amountFromQuote`: a fee's amount only counts when that number appears in its quote (with or without the RM prefix, in any rojak spelling — 1,200 / 1.2k); otherwise the quote's single amount is used.
- `dedupeTerms`: duplicate extractions of the same thing merge into one row — except fee offers with different amounts, and an add-on fee next to a non-add-on fee, which are different things and both stay.

`currentTerms` is not part of the extraction pipeline: it groups each deal's fee, deadline and payment_date rows into a current value with history, for the deal page display and for every ledger comparison (confirm, outcome, before-you-reply, alerts).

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
Do not invent terms. Do not merge separate asks into one term.
Every price is its own term of kind "fee", even inside a package or deliverable line: "1 reel + 2 stories for RM800" gives a deliverable term AND a fee term with amount 800. Put the number in "amount" even when it is written without RM ("1,500", "1.3k", "400", "500块").
A price for something EXTRA on top of the main fee (an extra story, raw files, more photos, rush delivery) is a fee with "addon": true. A new offer for the same work that replaces an earlier price (a counter-offer, a cut budget, a final price) has "addon": false.
A commission percentage ("10% commission") is a fee with amount null. What a product is worth ("worth RM199") is not a fee and not the amount of any term.
Reply with JSON only, no code fences, matching:
{"terms":[{"kind":"deliverable|fee|deadline|revisions|usage_rights|payment_date|other","description":"...","quote":"...","status":"proposed|agreed|rejected|unclear","amount":number|null,"addon":false,"sourceMessageIndex":0,"decidedInMessageIndex":number|null,"decisionQuote":"..."}]}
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
