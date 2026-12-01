# BriefCheck

**No contract? Your chat IS the contract.**

BriefCheck turns a messy client chat into a live record of what was actually agreed, and warns the creator in ringgit before they say yes to unpaid extra work. Built for Malaysian creators and freelancers who negotiate jobs in WhatsApp / Instagram / Xiaohongshu DMs in mixed English, Chinese and Malay — for the ILMUcode: Jom Bina hackathon (submission 8 Dec 2026, 12pm).

## Core features (all 9 run by 7 Dec)

1. **Chat import** — works today: a pasted WhatsApp chat export (the text must keep WhatsApp's date lines). Planned: .txt upload, plain pasted text from any app, Xiaohongshu screenshots, Instagram DM sync. Routes, limits and owners: [docs/integrations.md](docs/integrations.md).
2. **Deal ledger** — every term tagged Proposed / Agreed / Rejected / Unclear, linked to its source message. A term whose quote is not found in its message is dropped (quote check).
3. **Money at risk** — creator's rate card; "Saying yes = RM650 of unpaid work".
4. **Before-you-reply check** — paste the client's newest message for an instant verdict.
5. **Smart reply** — one-tap draft in the client's language mix.
6. **Confirmation message** — one tap writes a recap that locks terms in writing.
7. **Coverage check** — which apps and dates are loaded per deal; timeline gaps flagged.
8. **Demo deal** — labelled sample data, opens without login.
9. **Outcome log** — pushed back / re-priced / accepted; "RM protected" is counted from these taps.

## Channels (main, 1 Dec)

| App | How chats get in | Works today |
|---|---|---|
| WhatsApp | Export chat, then paste the text or upload the .txt | Paste: yes. Upload: not yet |
| Instagram DMs | Official API sync of her own professional account | Not yet |
| Xiaohongshu | Screenshots, read by ILMU | Not yet |
| Any other app | Paste plain text | Not yet (today the text needs WhatsApp date lines) |

BriefCheck only reads chats the creator gives it and only drafts replies; she always sends. Routes, limits and sources: [docs/integrations.md](docs/integrations.md).

## Design guarantees

- **Redaction before AI**: phone numbers, emails, IC numbers and bank details are masked in code before any model call.
- **Quote check in code**: an extracted term whose quoted words do not appear in its cited message is dropped.
- **RM figures computed in code, unit-tested** — never by the LLM. Run `npm test`.
- **One model call** extracts terms + intent together. Primary `ilmu-glm-5.3-flash`, fallback `ilmu-v3.1`. JSON validated with Zod.
- **No capture**: every ILMU call sends `X-ILMU-No-Capture: true`. Screenshots are not stored. BriefCheck drafts; the creator always sends.
- **Not legal advice**: the ledger shows what the chat suggests was agreed, not what is enforceable. Delete-anytime button on every deal.

## Stack

Next.js (App Router) on Vercel (region Singapore) · Supabase auth/DB/storage · ILMU API · Vitest.

## Develop

```bash
cp .env.local.example .env.local   # fill in Supabase + ILMU keys
npm install
npm test                           # unit tests (redaction, quote check, RM math, parsers)
npm run dev
node scripts/seed-demo.mjs         # seed the labelled demo deal
supabase/schema.sql                # run in the Supabase SQL editor
supabase/migrations/0002_owner_only_writes.sql   # then run this once
```

Login: email and password through Supabase Auth. Supabase's built-in email reaches project team members only, so turn off email confirmation in Supabase Auth before pilot users sign up. Each creator sees only their own deals; the demo deal is read-only and opens without login.

## Deploy

Push to GitHub → import in Vercel → set the env vars from `.env.local.example` → region Singapore. The demo deal works logged-out in a private window.

## Team

- Eugene — AI/prompts, video & pitch
- Jin Yang — backend, deploy
- Xiao You — frontend, users & data
