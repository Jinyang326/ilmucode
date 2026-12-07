# BriefCheck

**No contract? Your chat IS the contract.**

BriefCheck turns a messy client chat into a live record of what was actually agreed, so a creator knows the latest price, what is settled and what is still open before she replies. Built for Malaysian creators and freelancers who negotiate jobs in WhatsApp / Instagram / Xiaohongshu / WeChat in mixed English, Chinese and Malay — for the ILMUcode: Jom Bina hackathon (submission 8 Dec 2026, 12pm).

## Features

Status on 7 Dec: **Built** = in the code on `main`. **Tested live** = used on the live deploy.

1. **Getting chats in** — Built:
   - Synced chats from the Inbox (Instagram, WhatsApp Business, WeChat ClawBot), see [Channels](#channels). The connections themselves (Instagram, WhatsApp, WeChat) live in the **Get started** tab on the home page, addressable as `#apps`; one account per app, with Disconnect under each app (inline confirm; campaigns and notes stay); an account already linked to another BriefCheck user is refused with a clear message. Signing out lands on the sign-in page.
   - **Chat screenshots on a campaign** (Xiaohongshu or any app): up to 8 at a time, read by ILMU; only the messages not already saved in that campaign are added.
   - Pasted text or a WhatsApp .txt export (`/import`, linked from the Get started tab).
2. **Deal ledger** — Built: every term tagged Proposed / Agreed / Rejected / Unclear, linked to its source message. A term whose quote is not found in its message is dropped (quote check). Terms can be edited by hand; fee and date rows show their earlier values as history. Tap or hover a term name (Fee, Usage rights, Payment terms…) to see what it means.
3. **Latest price** — Built: the top of the ledger shows the last price talked about in the chat, its status (Agreed / Pending / Declined), its quote and the earlier amounts (RM500 → RM650 → RM800). Add-on fees (an extra story, raw files, rush delivery) are their own rows (terms.addon), so a re-priced add-on replaces its own earlier price, never the campaign price; the latest price is the main fee plus agreed add-ons. Campaign cards on the home page use the same price.
4. **Deal summary** — Built: one sentence on who the client is and what they want, then **Agreed** and **Still open** lists, then a chip per topic (fee, deliverables, deadline, usage rights, payment terms, revisions) showing whether the chat covers it. Fee counts only when an amount or rate is named; usage rights not mentioned is highlighted. Cached per deal and rewritten when its messages change.
5. **Inbox** — Built: a new person on a synced app shows up as a card; she answers once (yes / no) and the card never comes back. Yes asks which campaign first: a new one she names, or one she already has (a campaign sharing a word with the person's name is preselected).
   - **Likely brand** sorting with reasons she can read: Instagram verified, follower count, business/creator account (business discovery), brand or agency words in the name, username or bio (agencies, PR, talent managers and headhunters count as brand). The rest sit in **Other chats** — never called "personal" — with a one-tap **No to all**.
   - **Check first messages** (off by default, her choice): reads only the other person's first message, masked, and keeps a yes/no and a few words, never the message.
6. **Open-ask alerts and outcome log** — Built: a new brand ask in a synced chat is flagged on the deal and on the home page card; Pushed back / Re-priced / Accepted settle that ledger term; Re-priced asks for the new price and adds it to the latest price.
7. **Money tab** — Built: a date range (this month / last month / last 3 months / this year / all time / custom) filters the view; Received counts payments in the range, Agreed and Expected later as before; tap a box to see it as a donut by campaign. **Mark RM… as paid** on the ledger stores the amount paid (0011), so Received stays right after a fee is edited or re-negotiated later.
8. **Campaigns** — Built: create one with just a name, rename it, and see **In this campaign**: each synced chat, screenshot upload, WeChat note or import as an item, deleted whole or message by message (the terms taken from those messages go with them). On the home page, the campaign list searches and filters: every word must appear in the campaign name or its app ("glow ig" finds "Glow Serum" on Instagram, aliases like wa / wx / 微信 count); time by latest activity (this month / last month / last 3 months / this year / all time), status (open / agreed / paid / needs attention — an open brand ask or a missing term), one app, and sorting (recent / newest / highest fee). The search and filters are kept for the browser tab, not across tabs.
9. **Coverage check** — Built: gaps of more than 14 days between messages are flagged.
10. **Demo deal** — Built: labelled sample data, read-only, opens without login by direct link (`/deal/<id>`); the app no longer links to it.
11. **English / 中文** — Built: a switch on every page; the whole interface in Chinese (campaign and deal are 合作). AI-written text (summary, term descriptions) stays in English for now.
12. **Sample campaigns** — Built: **Add sample campaigns** on the Get started tab loads 3 made-up campaigns, labelled "(sample)", into the signed-in account through the normal import (a price that changed, a deal to mark as paid, a chat with gaps), so anyone trying BriefCheck sees every feature with content. Only the ones the account lacks are added.
13. **Onboarding tour** — Built: "How BriefCheck works", 5 steps; opens once for a new account (no campaigns, nothing connected) and any time from Get started.

Removed on 3–4 Dec: the rate card editor, the before-you-reply check, the smart reply draft, the confirmation message and the "RM protected" total. Rate card rows saved before still price the open-ask alerts.

## Channels

| App | How chats get in | Status |
|---|---|---|
| WhatsApp Business | Kapso Coexistence: a one-time permission card, then per-number webhooks; a new chat waits in the Inbox, its history loads after Yes; 14-day keep-alive; no groups | Built; tested live on 2 Dec (a team number: 2 chats, 2 deals) |
| Instagram DMs | Official Instagram API: Inbox card first; the 20 newest messages of a chat are read only after Yes | Built; tested live (connected 4 Dec; first Instagram campaign on 5 Dec); testers only until App Review (Meta reads only chats with people who have a role on the app) |
| WeChat | ClawBot: what she sends to her own bot, text and screenshot OCR, filed into a campaign from the Inbox; a forwarded WhatsApp-style chat (text with date/sender lines) keeps who said what, using the same parser as the paste import | Built; connected live on 5 Dec, international accounts too (Tencent's overseas host ilinkai.wechat.com); filing a note into a campaign not yet tested live |
| Xiaohongshu | Screenshots on a campaign, read by ILMU | Built |
| WhatsApp (personal) / any other app | Export or paste the text (`/import`), or screenshots | Built |

> **Instagram: tester accounts only.** The Meta app has not been through App Review, so its Instagram permissions have Standard Access: only people with a role on the Meta app (administrator, developer or tester) can connect Instagram; Meta refuses the connection for anyone else. To let someone test: an app administrator adds their Facebook account as a **Tester** in the Meta App Dashboard → **Roles** (in Business Manager if the app is connected to a business portfolio). They accept on Facebook: **Settings & privacy → Your activity → Apps and Websites → Requests → Accept**. Opening Instagram to everyone needs Advanced Access, which needs App Review and Business Verification.

BriefCheck only reads chats the creator gives it and never sends anything; she always replies herself. Routes, limits and sources: [docs/integrations.md](docs/integrations.md).

## Known limits

- **One account, one BriefCheck user.** A social account linked to one BriefCheck user cannot be connected by another, even after the first user disconnects it (freeing it would need a schema change).
- **One account per app.** Instagram, WhatsApp Business and WeChat each hold one connected account per BriefCheck user. To use a different account, disconnect first, then connect again.
- **Invited accounts only.** Right now Instagram and WhatsApp Business connect only for invited accounts; the Get started tab and the sign-in page say so. Anyone can paste a chat, upload a WhatsApp export or add screenshots, and can add the sample campaigns.
- **Instagram testers.** See the notice above: only people with a role on the Meta app until App Review.
- **Sign-in.** Google or Instagram only (no email or password). Instagram sign-in is untested for people without a role on the Meta app; pilot users should use Google.
- **WhatsApp Business.** No groups. 14-day keep-alive. One number per account.
- **WeChat.** A new scan replaces the earlier connection (scanning the same WeChat account again ends its earlier session, seen live on 5 Dec). Only one-on-one messages she sends or forwards to her own ClawBot are read (no groups); WeChat has no official way to read her other chats. Notes show one card per sender once migration 0012 is run (before it, one card per connection). Disconnect stops reading; there is no logout call, and connecting again means a new scan and a new ClawBot chat.
- **Disconnect** keeps campaigns, chats and notes. Chat cards still waiting for Yes/No from a disconnected app are hidden until she connects it again.
- **Sync timing.** Instagram is synced when the Inbox opens, on Sync now (at most once a minute per account) and by a daily cron at 03:00 UTC. WeChat is checked on every Sync now and when the Inbox opens. WhatsApp arrives in real time through Kapso webhooks.

## Design guarantees

- **Nothing read before Yes**: a new chat is known by who/when and public profile signals only. The one exception is the first-message check, which she turns on herself; it keeps only a yes/no and a short reason.
- **Masking before AI**: every chat, pasted, exported, screenshotted or synced (Kapso and Instagram through `appendToDeal`, WeChat notes through `redact`), is masked in code before any model call: phone numbers, emails, IC numbers, bank account numbers (also with spaces or dashes), WhatsApp group links, sender names and the values of name/address/bank/IC/contact form fields; prices and dates are kept. Screenshots are read by ILMU's vision model (sent with X-ILMU-No-Capture) and only the resulting text is masked.
- **Quote check in code**: an extracted term whose quoted words do not appear in its cited message is dropped.
- **Chat times in Malaysia time**: dates and times in a pasted or exported chat are read as Malaysia time (UTC+8), with one day/month order for the whole chat.
- **Code settles, after the model**: each term's status comes from the other side's direct reply (`settleStatus`, `settleWithDictionary`); a fee amount is checked against its quote (`amountFromQuote`); duplicate extractions are merged except fee offers with different amounts (`dedupeTerms`); the current fee, deadline and payment date come with their history (`currentTerms`), and the latest price is the current fee row.
- **Money totals computed in code, unit-tested** — never by the LLM. Run `npm test`.
- **Models**: one call extracts terms + status together; a separate short call writes the deal summary, and (only when she turned it on) one checks a first message. Primary `ilmu-glm-5.3-flash`, fallback `ilmu-v3.1`; JSON validated with Zod.
- **No capture**: every ILMU call sends `X-ILMU-No-Capture: true`. Screenshots are not stored.
- **Not legal advice**: the ledger shows what the chat suggests was agreed, not what is enforceable. Delete-anytime on every deal, every item added to it and every message.

## Stack

Next.js (App Router) on Vercel (region Singapore) · Supabase auth and Postgres · ILMU API · Simple Icons (app logos) · Vitest · Playwright.

## Develop

1. `cp .env.local.example .env.local` and fill in the Supabase and ILMU keys. Add `CONNECTION_SECRET` (the same value as on Vercel) to sync a real Instagram connection locally.
2. `npm install`
3. In the Supabase SQL editor, run `supabase/schema.sql`, then each migration once, in order:
   - `0002_owner_only_writes.sql`
   - `0003_channels.sql` (connections, conversations, inbox items)
   - `0004_kapso.sql` (WhatsApp Business)
   - `0005_deal_summary.sql` (deal summary cache)
   - `0006_deal_paid_at.sql` (Mark as paid)
   - `0007_brand_signals.sql` (Likely brand signals, first-message check, `user_settings`)
   - `0008_message_source.sql` (where each message came from, for deleting an item)
   - `0009_term_addon.sql` (add-on fee rows)
   - `0010_inbox_item_external_id.sql` (no duplicate WeChat notes when two syncs overlap)
   - `0011_deal_paid_amount.sql` (amount paid, for the Money tab)
   - `0012_inbox_item_sender.sql` (who sent each WeChat note; one inbox card per sender; the app works without it)
4. `node scripts/seed-demo.mjs` to add the labelled demo deal.
5. `npm test` for the unit tests (redaction, quote check, money maths, parsers, brand signals, campaign matching, summaries). `npm run typecheck` and `npm run lint` before every commit. `npm run e2e` (Playwright; ILMU and Kapso mocked; uses the Supabase keys in `.env.local` and a throwaway `@briefcheck.test` user that it deletes afterwards). `npm run model-test` (real chats in `.realchats/`, never committed; scored against `.realchats/expected.json`).

**Model test cases**: `scripts/model-test/cases/` is a committed set of 12 made-up edge-case chats (no real people or chats) with hand-checked answers in its `expected.json`, so the model score is repeatable on any machine without the local `.realchats/`. The harness runs both sets; committed cases are labelled `cases/<file>`. `MODEL_TEST_FILES` (comma-separated substrings) runs only the matching chats. Example: `MODEL_TEST_MODELS=ilmu-glm-5.3-flash MODEL_TEST_RUNS=3 npm run model-test` (calls the paid ILMU API; output in `scripts/model-test/out/`, git-ignored).
6. `npm run dev`

Wording: every interface line is English in the code and looked up in `src/lib/i18n-zh.ts` for 中文 (a missing line shows in English). Wrap new text in `t("…")` from `useLang()` and add its Chinese there.

Login: social only, "Continue with Google" or "Continue with Instagram" (Supabase OAuth, returning through `/auth/callback`; the Instagram identity comes through Meta's Facebook Login for Business provider). Both providers must be turned on in Supabase Auth. Email sign-up and password reset were removed on 5 Dec. "Continue with Instagram" has not yet been tried by someone without a role on the Meta app; until it has, point pilot users to "Continue with Google". Each creator sees only their own deals; the demo deal is read-only and opens without login.

Signed out, a visitor is sent to the sign-in page from every app page (middleware): `/login`, `/deal/<id>` (so the demo deal opens without an account), `/api/*` (each route decides 401/403 itself) and `/auth/*` (the OAuth return) stay open. The sign-in page remembers where she was heading (`?next=…`, only a same-site path is honoured) and takes her back there after signing in.

## Deploy

Push to GitHub → import in Vercel → set the env vars from `.env.local.example` → region Singapore. A daily Vercel cron (vercel.json: `/api/cron/sync`, 03:00 UTC = 11:00 MYT, needs `CRON_SECRET`) syncs every active connection; the Inbox also syncs when it opens. The demo deal works logged-out in a private window.

Vercel deploys only commits whose author is a member of the Vercel team. Before committing on a shared machine, set this repo's git author to your own team account (`git config user.name` / `git config user.email`), or the push lands on GitHub but never deploys.

## Team

- Eugene — AI/prompts, video & pitch
- Jin Yang — backend, deploy
- Xiao You — frontend, users & data
