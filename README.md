# BriefCheck

**No contract? Your chat IS the contract.**

BriefCheck turns a messy client chat into a live record of what was actually agreed, and warns the creator in ringgit before they say yes to unpaid extra work. Built for Malaysian creators and freelancers who negotiate jobs in WhatsApp / Instagram / Xiaohongshu DMs in mixed English, Chinese and Malay — for the ILMUcode: Jom Bina hackathon (submission 8 Dec 2026, 12pm).

## Core features (target: all 9 by 7 Dec)

Status on 3 Dec: **Built** = in the code on `main`, not yet tried on a live deploy. **Planned** = not in the code yet.

1. **Chat import** — Built: pasted text, .txt upload, and Xiaohongshu screenshot import. Routes, limits and owners: [docs/integrations.md](docs/integrations.md).
2. **Deal ledger** — Built: every term tagged Proposed / Agreed / Rejected / Unclear, linked to its source message. A term whose quote is not found in its message is dropped (quote check). Terms can be edited by hand; fee and date rows show their earlier values as history.
3. **Money at risk** — Built: rate card (one per deal for now; one per creator is planned); "Saying yes = RM650 of unpaid work".
4. **Before-you-reply check** — Built: paste the client's newest message for an instant verdict.
5. **Smart reply** — Built: one-tap draft in the client's language mix.
6. **Confirmation message** — Built: one tap saves a recap as the written record; today the recap is the drafted reply. Planned: a recap built from the agreed terms.
7. **Coverage check** — Built: gaps of more than 14 days between messages are flagged. A deal holds one app for now; cross-app coverage is planned.
8. **Demo deal** — Built: labelled sample data, opens without login.
9. **Outcome log** — Built: pushed back / re-priced / accepted; "RM protected" is counted from these taps.

## Channels (main, 3 Dec)

| App | How chats get in | Works today |
|---|---|---|
| WhatsApp (paste / export) | Export chat, then paste the text or upload the .txt | Yes |
| WhatsApp Business | Kapso Coexistence: per-number webhook files new messages into the deal; the history loads after she says Yes on the consent card; 14-day keep-alive; no groups | Yes |
| Instagram DMs | Official Instagram API: consent card first, and the 20 newest messages of a chat are read only after Yes | Yes (testers only until App Review) |
| Xiaohongshu | Screenshots, read by ILMU | Yes |
| WeChat | ClawBot: what she sends to her own bot, text and screenshot OCR | Yes |
| Any other app | Paste plain text | Yes |

Consent cards: a new conversation shows up as who/when only; its text is read only after she says Yes. Open-ask alerts: a new brand ask in a synced chat is flagged on the deal (banner with pushed-back / re-priced / accepted buttons) and on the home page card.

BriefCheck only reads chats the creator gives it and only drafts replies; she always sends. Routes, limits and sources: [docs/integrations.md](docs/integrations.md).

## Design guarantees

- **Masking before AI**: in pasted and exported chats, phone numbers, emails, IC numbers, bank account numbers (also with spaces or dashes), WhatsApp group links, sender names and the values of name/address/bank/IC/contact form fields are masked in code before any model call; prices and dates are kept. Screenshots are read by ILMU's vision model (sent with X-ILMU-No-Capture) and only the resulting text is masked.
- **Quote check in code**: an extracted term whose quoted words do not appear in its cited message is dropped.
- **RM figures computed in code, unit-tested** — never by the LLM. Run `npm test`.
- **One model call** extracts terms + intent together. Default primary `ilmu-glm-5.3-flash`, fallback `ilmu-v3.1`; the primary is confirmed by the real-chat test before the prompts freeze on 3 Dec. JSON validated with Zod.
- **No capture**: every ILMU call sends `X-ILMU-No-Capture: true`. Screenshots are not stored. BriefCheck drafts; the creator always sends.
- **Not legal advice**: the ledger shows what the chat suggests was agreed, not what is enforceable. Delete-anytime button on every deal.

## Stack

Next.js (App Router) on Vercel (region Singapore) · Supabase auth and Postgres · ILMU API · Vitest.

## Develop

1. `cp .env.local.example .env.local` and fill in the Supabase and ILMU keys.
2. `npm install`
3. In the Supabase SQL editor, run `supabase/schema.sql`, then `supabase/migrations/0002_owner_only_writes.sql` once.
4. `node scripts/seed-demo.mjs` to add the labelled demo deal.
5. `npm test` for the unit tests (redaction, quote check, RM maths, parsers).
6. `npm run dev`

Login: email and password through Supabase Auth. Supabase's built-in email reaches project team members only, so turn off email confirmation in Supabase Auth before pilot users sign up. Each creator sees only their own deals; the demo deal is read-only and opens without login.

## Deploy

Push to GitHub → import in Vercel → set the env vars from `.env.local.example` → region Singapore. The demo deal works logged-out in a private window.

## Team

- Eugene — AI/prompts, video & pitch
- Jin Yang — backend, deploy
- Xiao You — frontend, users & data
