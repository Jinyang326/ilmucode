# Channels and integration

BriefCheck reads only the chats the creator chooses to give it, and only drafts replies; she always sends. There is no official way to sync a personal WhatsApp or a personal Xiaohongshu account, so those chats come in by export, paste, share or screenshot.

Status below is `main` at 6e73de0 on 1 Dec 2026. Update this file in the same PR when a route ships. The team plan (Google Doc, Jinyang tab, "Channels and integration") holds the same table.

## Import routes

| App | Route in | Works on main today | Owner, day |
|---|---|---|---|
| WhatsApp | Export chat (without media), then paste the text or upload the .txt file. This is WhatsApp's own feature. | Paste: yes, if the text keeps WhatsApp's date lines. File upload: no. | Jin Yang, Wed 2 Dec |
| Instagram DMs | Sync her own professional account through the official API. Only the 20 most recent messages in a chat can be read, so sync and save often. | No. The app menu lists Instagram, but the text must be pasted in WhatsApp format. | Jin Yang, Thu 3 Dec |
| Xiaohongshu | Screenshots, read by ILMU flash. Official connectors cover enterprise and KOS employee accounts only. | No. The screen asks for typed or OCR text for now. | Eugene, Thu 3 Dec |
| Any other app | Paste plain text. | No. Text without WhatsApp date lines returns "no messages parsed". | Jin Yang, Wed 2 Dec |

Where this lives in the code:

- `src/app/import/page.tsx`: one text box. The app menu only sets `appSource`; it does not change how the text is read.
- `src/app/api/import/route.ts`: JSON body `{ clientName, appSource, creatorName?, chatText }`. Returns 401 when signed out. Every source goes through `parseWhatsApp`. More than 500 messages is rejected.
- `src/lib/chatImport.ts`: `parseWhatsApp` starts a message only on a WhatsApp date line. Other lines join the message above, or become system lines when there is none, so plain text gives zero messages.

## One-tap routes from her phone, with no connector

- **Android share target.** Once BriefCheck is installed as a web app, it appears in the share sheet. Needs a `share_target` entry in the manifest; files need `POST` with `multipart/form-data`; Chrome for Android 76 or later. Stretch.
- **iPhone Shortcut.** An iOS Shortcut, "Send to BriefCheck", set to show in the share sheet, sends the shared text or image to `/api/import` with Get Contents of URL (POST, with a JSON, Form or File body). It needs a per-user upload token, because the Shortcut does not carry the browser's sign-in. Stretch.
- **Copy and paste.** Works from every app and stays the fallback.

## Sending her reply (not built; Xiao You, before-you-reply screen)

- Copy button.
- Open in WhatsApp: `https://wa.me/?text=${encodeURIComponent(draft)}` opens WhatsApp's contact picker with the draft filled in; she picks the chat and taps send.
- Share button: `navigator.share({ text: draft })`. HTTPS only, must run from a tap, and not every browser has it, so the copy button stays.

## Not used

- Unofficial WhatsApp bridges and linked-device tools. WhatsApp says unofficial apps can get an account banned.
- Sending through the WhatsApp Business API or the Instagram API. WhatsApp allows only pre-approved templates, and only to users who opted in, once 24 hours have passed since their last message; Instagram allows a reply only within 24 hours of the user's message. BriefCheck needs neither, because she sends.

## Automation

- None runs today: no cron, no reminders, no sync.
- Vercel Hobby allows a cron job once a day at most, starting any time within the scheduled hour; a more frequent schedule fails at deploy. An hourly Instagram sync is not possible there, so sync when she opens the deal.
- Proposed, not yet agreed: a missing-item check that lists what the chat does not yet cover (rate, deliverables, usage period, deadline, payment terms, revisions) and drafts a question to the brand. It needs no cron.

## Sources

- WhatsApp chat export: https://whatsapp.com/faq/en/android/23756533
- Instagram send window: https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/messaging-api
- Instagram 20-message limit: https://developers.facebook.com/docs/graph-api/reference/message
- Xiaohongshu connectors: https://b.163.com/docs/qiyu/integrations/xiaohongshu
- Android share target: https://developer.chrome.com/docs/capabilities/web-apis/web-share-target
- iOS share sheet: https://support.apple.com/en-az/guide/shortcuts/apd7644168e1/ios
- iOS Get Contents of URL: https://support.apple.com/guide/shortcuts/apd58d46713f/ios
- wa.me links: https://whatsapp.com/faq/en/general/26000030
- navigator.share: https://developer.mozilla.org/en-US/docs/Web/API/Navigator/share
- Unofficial WhatsApp apps: https://faq.whatsapp.com/1217634902127718
- WhatsApp Business messages: https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages
- Vercel cron limits: https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing
