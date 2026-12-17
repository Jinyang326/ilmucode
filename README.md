# BriefCheck

A campaign ledger for Malaysian creators and freelancers who agree on work and fees over chat.

ILMUcode: Jom Bina hackathon · December 2026

A brand offers RM300 for a reel. The creator asks for RM500. They settle on RM450, then discuss revisions in Chinese and payment in Malay. BriefCheck keeps the latest fee beside the message that supports it, so the creator can check what changed and what still needs an answer before replying.

## Who does what

- The creator chooses which chats belong to a campaign, checks the terms, edits mistakes and records payments. BriefCheck never sends a reply.
- ILMU reads screenshots, extracts terms with supporting quotes and writes a short summary of what is agreed and what is still open.
- The code checks each quote against its source, uses replies to settle the status of a term, keeps earlier offers and calculates the money totals.

## Flow in the app

| Step | Screen | What the user does | Main files |
|---|---|---|---|
| 1 | Get started | Sign in, add three sample campaigns, connect an app or start with a pasted chat. | `src/app/page.tsx`, `src/lib/sampleCampaigns.ts` |
| 2 | Import | Paste messages or upload a WhatsApp text export. Dates and times are read in Malaysia time. | `src/app/import/page.tsx`, `src/lib/chatImport.ts` |
| 3 | Inbox | Review **Likely brand** and **Other chats**. Choose **Yes** to file a chat in a new or existing campaign, or **No** to dismiss it. | `src/app/inbox/page.tsx`, `src/lib/brandSignals.ts` |
| 4 | Campaign | Add up to eight screenshots at a time. Check the summary, follow a term back to its message and compare earlier fees or dates. | `src/app/deal/[id]/page.tsx`, `src/lib/currentTerms.ts` |
| 5 | Open asks | Record whether you pushed back, re-priced or accepted a new request. Enter the extra fee if you re-priced it. | `src/lib/alerts.ts`, `src/lib/latestPrice.ts` |
| 6 | AI content assistant | Generate three post ideas, a video script or a caption from the campaign terms. Add brand notes or paste a chosen idea for the next draft. | `src/app/components/CampaignStudio.tsx`, `src/app/api/deals/[id]/studio/route.ts` |
| 7 | Campaign calendar | Pick a filming date and a submission deadline. Review deadlines found in the brand chat below the date fields. | `src/app/components/CampaignStudio.tsx` |
| 8 | Money | Mark a campaign as paid, choose a date range and open a total to see the breakdown by campaign. | `src/app/page.tsx`, `src/lib/money.ts` |

Import and Inbox are alternative ways to start. A campaign can hold several chats, screenshot uploads and notes. Removing a message also removes the terms taken from it.

### Example (Lumi Glow, one of the sample campaigns)

Choose **Get started → Add sample campaigns** and open **Lumi Glow (sample)**. The fee history follows the three offers above. Mei's “ok can, RM450” confirms the final amount. The chat also covers one revision, posting by 15 December and payment by bank transfer within 14 days of posting. It says nothing about usage rights. That is a question Mei can take back to the brand.

## File structure

The interface calls a job a campaign. Routes and database tables use the word `deal`.

```text
ilmucode/
├── src/
│   ├── app/
│   │   ├── page.tsx             campaigns, Get started and Money
│   │   ├── login/ and auth/     sign-in and session callbacks
│   │   ├── import/              pasted chats and WhatsApp exports
│   │   ├── inbox/               incoming chats and notes
│   │   ├── deal/[id]/           campaign ledger
│   │   ├── components/          shared interface
│   │   └── api/                 server routes and scheduled sync
│   └── lib/
│       ├── providers/           messaging services
│       ├── ingest/              consent, sync, messages and summaries
│       ├── ilmu.ts              model calls and response checks
│       ├── quoteCheck.ts        evidence for each term
│       ├── termStatus.ts        replies and term status
│       ├── latestPrice.ts       main fee and add-ons
│       └── money.ts             payment totals
├── supabase/                    schema and ordered migrations
├── scripts/                     demo seed and model tests
├── e2e/                         Playwright tests
└── docs/                        integration notes
```

## Build parts

| Part | Owner |
|---|---|
| AI, prompts, video and pitch | Eugene |
| Backend and deployment | Jin Yang |
| Frontend, users and data, AI content assistant, and campaign calendar | Xiaoyou |

## Stack

Next.js App Router · React · TypeScript · Supabase Auth and Postgres · ILMU API · Vercel (Singapore) · Vitest · Playwright

## Setup

```sh
git clone https://github.com/YoyoCheah/ilmucode.git
cd ilmucode
npm ci
cp .env.local.example .env.local
```

1. Fill in the Supabase URL, anon key, service role key and ILMU settings in `.env.local`. Keep server keys private.
2. In the Supabase SQL editor, run [schema.sql](supabase/schema.sql), then run each [migration](supabase/migrations/) once in numerical order, from `0002` through `0013`.
3. Configure Google and Facebook Login for Business in Supabase Auth for the Google and Instagram sign-in buttons. Allow the app's `/auth/callback` URL. Use Google for an initial test.
4. Run `npm run dev` and open [localhost:3000](http://localhost:3000). Sign in to add the sample campaigns. They use the normal import flow and call ILMU.

For a separate read-only demo, run `node scripts/seed-demo.mjs`. The demo opens without sign-in at its direct `/deal/<id>` link.

## Channels

| App | What reaches BriefCheck | Limits |
|---|---|---|
| WhatsApp Business | Kapso webhooks deliver updates. Chat history loads after **Yes**. | Invited numbers only. No groups. Keep the connection active every 14 days. |
| Instagram | After **Yes**, the app reads the 20 newest messages in the conversation. | Invited accounts with a Meta app role until App Review. |
| WeChat | Send or forward text and screenshots directly to your ClawBot. File the notes from the Inbox. | The bot cannot read other chats or groups. Reconnecting requires a new scan. |
| Xiaohongshu, personal WhatsApp and other apps | Add screenshots to a campaign, paste text or import a WhatsApp text export. | Manual import only. |

Connect one account per app under **Get started**. Disconnecting keeps existing campaigns and notes. A linked social account stays tied to the same BriefCheck user even after disconnecting.

See [channel setup and routes](docs/integrations.md) for provider settings. To read an existing encrypted Instagram connection locally, use the same `CONNECTION_SECRET` as the deployment.

## How the ledger works

- **Evidence.** A term is dropped if its quote is missing from the cited message. The ledger labels terms Proposed, Agreed, Rejected or Unclear.
- **Price.** The latest main fee can still be pending or declined. Agreed extras are added separately. Changing the price of an extra story replaces its earlier price without changing the main fee.
- **Payments.** Marking a campaign as paid saves the amount at that point. A later fee edit leaves the received amount intact. The date filter uses the payment date for Received.
- **Coverage.** A gap of more than 14 days between messages is flagged so the creator can check for missing context.

## Content and scheduling

Open one of your campaigns and scroll below the ledger. Choose post ideas, video script or caption, then pick a natural, Malaysian, playful or professional tone and a draft language (English, Chinese or Bahasa Melayu). The assistant reads relevant ledger terms and any brief you add. Its output is editable in the page. Copy a draft you want to keep before leaving.

The campaign calendar saves your filming date and submission deadline to the campaign. It lists deadlines extracted from the brand chat separately so you can check the wording before choosing a date. It warns if filming is scheduled after submission. The AI assistant and date editor are available to campaign owners.

## What ILMU sees

The app masks names, contact details, identity and bank account numbers and WhatsApp group links in chat text before extraction. Prices and dates stay visible. Screenshots go to ILMU vision **before masking**. The app masks the resulting text and does not store the images.

**Check first messages** is off by default. When enabled, it sends the other person's masked first message for classification and keeps the decision and a short reason. ILMU requests include `X-ILMU-No-Capture: true`. For content generation, BriefCheck masks the selected ledger descriptions, quotes and extra brief before sending them to ILMU. The default models are `ilmu-glm-5.3-flash` and fallback `ilmu-v3.1`.

## Deploy on Vercel

Import the repository, set the variables listed in [.env.local.example](.env.local.example) and configure the production auth callback. [vercel.json](vercel.json) selects Singapore and schedules `/api/cron/sync` daily at 03:00 UTC (11:00 MYT). Set `CRON_SECRET` for that route. Opening the Inbox also triggers a sync.

For an existing deployment, run [`0013_campaign_schedule.sql`](supabase/migrations/0013_campaign_schedule.sql) in the Supabase project's SQL Editor to enable date saving. Check the production project's Git repository and branch in Vercel before deploying. Pushing to a fork only triggers deployments for projects connected to that fork.

## Known limits

- A matching quote confirms the words appeared in the chat. Review the surrounding messages before relying on the interpretation. BriefCheck cannot determine whether an agreement is legally enforceable.
- The interface switches between English and 中文. AI summaries and term descriptions remain in English. The content assistant has its own draft language selector.
- The team's December 2026 notes report live WhatsApp Business and Instagram tests. WeChat connected successfully, but filing a WeChat note into a campaign was still unverified in those tests.

## Working rules

- Run `npm test`, `npm run typecheck` and `npm run lint` before committing.
- Use a test Supabase project for `npm run e2e`. Playwright mocks ILMU and Kapso and creates a temporary Supabase user.
- `npm run model-test` calls the **paid ILMU API**. It uses [fictional cases](scripts/model-test/cases/) and any local cases in `.realchats/`. Keep real chats and model output out of Git.
- Wrap new interface text in `t("…")` from `useLang()` and add the translation to [i18n-zh.ts](src/lib/i18n-zh.ts).
