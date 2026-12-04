# BriefCheck

**No contract? Your chat IS the contract.**

BriefCheck turns a messy client chat into a live record of what was actually agreed, and warns the creator in ringgit before they say yes to unpaid extra work. Built for Malaysian creators and freelancers who negotiate jobs in WhatsApp / Instagram / Xiaohongshu DMs in mixed English, Chinese and Malay — for the ILMUcode: Jom Bina hackathon (submission 8 Dec 2026, 12pm).

## Core features (target: all 9 by 7 Dec)

Status on 3 Dec: **Built** = in the code on `main`. **Tested live** = used on the live deploy.

1. **Chat import** — Built: pasted text, .txt upload, and Xiaohongshu screenshot import. Routes, limits and owners: [docs/integrations.md](docs/integrations.md).
2. **Deal ledger** — Built: every term tagged Proposed / Agreed / Rejected / Unclear, linked to its source message. A term whose quote is not found in its message is dropped (quote check). Terms can be edited by hand; fee and date rows show their earlier values as history.
3. **Money at risk** — Built: rate card (one per deal for now; one per creator is planned); "Saying yes = RM650 of unpaid work".
4. **Before-you-reply check** — Built: paste the client's newest message for an instant verdict.
5. **Smart reply** — Built: one-tap draft in the client's language mix.
6. **Confirmation message** — Built: one tap saves a recap as the written record; today the recap is the drafted reply. Planned: a recap built from the agreed terms.
7. **Coverage check** — Built: gaps of more than 14 days between messages are flagged. A deal holds one app for now; cross-app coverage is planned.
8. **Demo deal** — Built: labelled sample data, opens without login.
9. **Outcome log** — Built: pushed back / re-priced / accepted on a brand-ask alert settle that ledger term. The ledger shows the latest price and its status (pending/agreed) where "RM protected" used to be.

## Channels (main, 3 Dec)

| App | How chats get in | Status |
|---|---|---|
| WhatsApp (paste / export) | Export chat, then paste the text or upload the .txt | Built |
| WhatsApp Business | Kapso Coexistence: per-number webhook files new messages into the deal; the history loads after she says Yes on the consent card; 14-day keep-alive; no groups | Built; tested live on 2 Dec (a team number: 2 chats, 2 deals) |
| Instagram DMs | Official Instagram API: consent card first, and the 20 newest messages of a chat are read only after Yes | Built; not yet connected live (testers only until App Review) |
| Xiaohongshu | Screenshots, read by ILMU | Built |
| WeChat | ClawBot: what she sends to her own bot, text and screenshot OCR | Built; not yet connected live |
| Any other app | Paste plain text | Built |

Consent cards: a new conversation shows up as who/when only; its text is read only after she says Yes. Open-ask alerts: a new brand ask in a synced chat is flagged on the deal (banner with pushed-back / re-priced / accepted buttons) and on the home page card.

BriefCheck only reads chats the creator gives it and only drafts replies; she always sends. Routes, limits and sources: [docs/integrations.md](docs/integrations.md).

## Design guarantees

- **Masking before AI**: every chat, pasted, exported or synced (Kapso and Instagram through `appendToDeal`, WeChat notes through `redact`), is masked in code before any model call: phone numbers, emails, IC numbers, bank account numbers (also with spaces or dashes), WhatsApp group links, sender names and the values of name/address/bank/IC/contact form fields; prices and dates are kept. Screenshots are read by ILMU's vision model (sent with X-ILMU-No-Capture) and only the resulting text is masked.
- **Quote check in code**: an extracted term whose quoted words do not appear in its cited message is dropped.
- **Code settles, after the model**: each term's status comes from the other side's direct reply (`settleStatus`, `settleWithDictionary`); a fee amount is checked against its quote (`amountFromQuote`); duplicate extractions are merged except fee offers with different amounts (`dedupeTerms`); the deal page shows the current fee, deadline and payment date with history (`currentTerms`).
- **RM figures computed in code, unit-tested** — never by the LLM. Run `npm test`.
- **One model call** extracts terms + intent together. Primary `ilmu-glm-5.3-flash`, picked from the real-chat test; fallback `ilmu-v3.1`; prompts frozen on 2 Dec (docs/prompts.md). JSON validated with Zod.
- **No capture**: every ILMU call sends `X-ILMU-No-Capture: true`. Screenshots are not stored. BriefCheck drafts; the creator always sends.
- **Not legal advice**: the ledger shows what the chat suggests was agreed, not what is enforceable. Delete-anytime button on every deal.

## Stack

Next.js (App Router) on Vercel (region Singapore) · Supabase auth and Postgres · ILMU API · Vitest.

## Develop

1. `cp .env.local.example .env.local` and fill in the Supabase and ILMU keys.
2. `npm install`
3. In the Supabase SQL editor, run `supabase/schema.sql`, then `supabase/migrations/0002_owner_only_writes.sql`, `supabase/migrations/0003_channels.sql` and `supabase/migrations/0004_kapso.sql` once each, in that order.
4. `node scripts/seed-demo.mjs` to add the labelled demo deal.
5. `npm test` for the unit tests (redaction, quote check, RM maths, parsers). `npm run typecheck` and `npm run lint` before every commit. `npm run e2e` (Playwright; ILMU and Kapso mocked; uses the Supabase keys in `.env.local` and a throwaway `@briefcheck.test` user that it deletes afterwards). `npm run model-test` (real chats in `.realchats/`, never committed; scored against `.realchats/expected.json`).
6. `npm run dev`

Login: email and password through Supabase Auth. Supabase's built-in email reaches project team members only, so turn off email confirmation in Supabase Auth before pilot users sign up. Forgot password: there is no self-serve reset email (Supabase's built-in email reaches team members only); the login page tells her to email the team, and a team member runs `node scripts/reset-password.mjs <email> <newPassword>` locally with the service role key. There is no change-password page yet. Each creator sees only their own deals; the demo deal is read-only and opens without login.

## Deploy

Push to GitHub → import in Vercel → set the env vars from `.env.local.example` → region Singapore. A daily Vercel cron (vercel.json: `/api/cron/sync`, 03:00 UTC = 11:00 MYT, needs `CRON_SECRET`) syncs every active connection. The demo deal works logged-out in a private window.

## Team

- Eugene — AI/prompts, video & pitch
- Jin Yang — backend, deploy
- Xiao You — frontend, users & data
