-- 0008: where each message came from, so a campaign can list what was added
-- to it and delete one item. Run once in the Supabase SQL editor after 0007.
--   source: 'chat' (a synced chat from the inbox), 'screenshots' (one upload),
--           'note' (a WeChat note), 'import' (a pasted or exported chat)
--   source_ref: the conversation id, upload id, note id or import id
-- Messages saved before this have no source and show as "Earlier messages".

alter table messages add column if not exists source text;
alter table messages add column if not exists source_ref text;
create index if not exists messages_deal_source on messages (deal_id, source, source_ref);
