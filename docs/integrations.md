# Channels and integration

BriefCheck reads only the chats the creator chooses to give it, and only drafts replies; she always sends. There is no official way to sync a personal WhatsApp or a personal Xiaohongshu account, so WhatsApp chats arrive by export, paste or the Kapso Coexistence webhook, and Xiaohongshu chats by screenshot.

Status below is `main` on 3 Dec 2026. Update this file in the same PR when a route ships. The Jinyang tab in the team Google Doc mirrors this table; both are updated in the same change.

## Import routes

| App | Route in | Status | Notes |
|---|---|---|---|
| WhatsApp (paste / export) | Export chat (without media), then paste the text or upload the .txt file. | Built. | This is WhatsApp's own export feature. |
| Instagram DMs | Sync her own professional account through the official Instagram API. | Built; tested live (connected 4 Dec, first campaign 5 Dec); testers only until App Review. | Consent card first; the 20 newest messages of a chat are read only after she says Yes. |
| Xiaohongshu | Screenshots, read by ILMU flash. Official connectors cover enterprise and KOS employee accounts only. | Built. | The screenshots are sent with X-ILMU-No-Capture; only the transcribed text is stored (masked). |
| WhatsApp Business | Kapso Coexistence: a per-number webhook (`whatsapp.message.received` / `whatsapp.message.sent`) files new messages into the deal. | Built; tested live on 2 Dec (a team number: 2 chats, 2 deals). | History loads after she says Yes on the consent card; a 14-day keep-alive holds the connection; group chats are not supported. |
| WeChat | ClawBot: what she sends to her own bot arrives as notes (text and screenshot OCR). | Built; not yet connected live. | She assigns each note to a deal in the inbox. |
| Any other app | Paste plain text. | Built. | Lines without WhatsApp date lines are read as plain messages. |

Where this lives in the code:

- `src/app/import/page.tsx`: paste box, .txt upload, screenshot upload; the app menu sets `appSource`.
- `src/app/api/import/route.ts`: JSON body `{ clientName, appSource, creatorName?, chatText }`. Returns 401 when signed out. More than 500 messages is rejected.
- `src/lib/chatImport.ts`: `parseWhatsApp` starts a message on a WhatsApp date line; `parsePlainText` reads plain lines (Me / named sender prefixes).
- `src/app/api/webhooks/kapso/route.ts`: the Kapso webhook receiver (signature-verified, idempotent); `src/lib/providers/kapsoEvents.ts` files the events.
- `src/lib/providers/instagram.ts` / `src/app/api/sync/route.ts`: the Instagram sync; `src/lib/ingest/consent.ts`: the consent cards and the Yes decision.
- `src/lib/providers/wechat.ts`: the ClawBot connection and item sync.

## Several accounts per app

- The Apps tab lists every active account of an app on its own line (handle and sync clock), each with its own Disconnect; "Disconnect all" sits under the Connected badge when there are two or more. `POST /api/connect/disconnect` takes an optional `connectionId` to revoke one account (scoped to her rows of that provider).
- "+ Add another account" (Instagram, WeChat) starts the same connect flow without touching the accounts she already has: Instagram's callback already adds one row per account; WeChat's status poll takes `add=1` and keeps her other WeChat rows active (a plain re-scan still revokes them).
- WhatsApp Business stays one number per BriefCheck account (a second number did not connect through Kapso in testing on 5 Dec); the card says so and offers Disconnect to switch numbers. The connect route still accepts `{ "add": true }` (a fresh setup link) for when this is retried.

## WeChat notes, one card per sender

- Each inbox item keeps the WeChat account that sent it to the ClawBot (`inbox_items.sender`, migration 0012, from the message's `from_user_id`). `/api/inbox` groups unassigned items per connection and sender (`src/lib/wechatGroups.ts`); the card shows the count and the newest previews.
- `POST /api/inbox/assign` takes `itemIds` and files the whole card to one campaign in one extraction, in arrival order. Items saved before 0012 group per connection.

## Consent cards and open-ask alerts

- A new conversation from any channel shows up as a card with who/when only — no message text is read or stored before she says Yes.
- After Yes, new brand messages are filed and their terms extracted. An open ask (a still-open term whose source message is from the client) is flagged as a banner on the deal page — with pushed back / re-priced / accepted buttons — and as a count on the home page card. An alert hides once the term is settled, edited, or an outcome was logged for it.

## One-tap routes from her phone, with no connector

- **Android share target.** Once BriefCheck is installed as a web app, it appears in the share sheet. Needs a `share_target` entry in the manifest; files need `POST` with `multipart/form-data`; Chrome for Android 76 or later. Stretch.
- **iPhone Shortcut.** An iOS Shortcut, "Send to BriefCheck", set to show in the share sheet, sends the shared text or image to `/api/import` with Get Contents of URL (POST, with a JSON, Form or File body). It needs a per-user upload token, because the Shortcut does not carry the browser's sign-in. Stretch.
- **Copy and paste.** Works from every app and stays the fallback.

## Sending her reply (built; Xiao You, before-you-reply screen)

- Copy button.
- Open in WhatsApp: `https://wa.me/?text=${encodeURIComponent(draft)}` opens WhatsApp's contact picker with the draft filled in; she picks the chat and taps send.
- Share button: `navigator.share({ text: draft })`. HTTPS only, must run from a tap, and not every browser has it, so the copy button stays.

## Not used

- Unofficial WhatsApp bridges and linked-device tools. WhatsApp says unofficial apps can get an account banned.
- Sending through the Instagram API or the WhatsApp Business API for outbound messages. WhatsApp allows only pre-approved templates, and only to users who opted in, once 24 hours have passed since their last message; Instagram allows a reply only within 24 hours of the user's message. BriefCheck needs neither, because she sends. (Kapso Coexistence files INBOUND messages only; her own phone replies arrive as `whatsapp.message.sent` events, not as API sends.)

## Automation

- The Kapso webhook pushes WhatsApp messages in as they arrive (Kapso calls us; nothing polls for them). The inbox calls `POST /api/sync` when she opens the home page, which syncs her active connections. A daily Vercel cron (`GET /api/cron/sync`, 03:00 UTC, authorized with `Bearer ${CRON_SECRET}`) runs `syncAll` over every active connection. Vercel Hobby allows a cron job once a day at most, which is why the Instagram sync also runs on page open rather than hourly.
- Proposed, not yet agreed: a missing-item check that lists what the chat does not yet cover (rate, deliverables, usage period, deadline, payment terms, revisions) and drafts a question to the brand. It needs no cron.

## Sources

- WhatsApp chat export: https://whatsapp.com/faq/en/android/23756533
- Instagram send window: https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/messaging-api
- Instagram 20-message limit: https://developers.facebook.com/docs/graph-api/reference/message
- Meta app roles (Testers, how to accept): https://developers.facebook.com/documentation/development/build-and-test/app-roles
- Standard vs Advanced Access: https://developers.facebook.com/documentation/development/graph-api/overview/access-levels
- Xiaohongshu connectors: https://b.163.com/docs/qiyu/integrations/xiaohongshu
- Android share target: https://developer.chrome.com/docs/capabilities/web-apis/web-share-target
- iOS share sheet: https://support.apple.com/en-az/guide/shortcuts/apd7644168e1/ios
- iOS Get Contents of URL: https://support.apple.com/guide/shortcuts/apd58d46713f/ios
- wa.me links: https://whatsapp.com/faq/en/general/26000030
- navigator.share: https://developer.mozilla.org/en-US/docs/Web/API/Navigator/share
- Unofficial WhatsApp apps: https://faq.whatsapp.com/1217634902127718
- WhatsApp Business messages: https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages
- Vercel cron limits: https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing
