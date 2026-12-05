-- 0012: a WeChat inbox item keeps who sent it to the ClawBot (the message's
-- from_user_id), so the inbox shows one card per sender and files the whole
-- group to one campaign. Run once in the Supabase SQL editor after 0011.
-- Until then the app inserts without the column and groups per connection,
-- so nothing breaks. Items saved before 0012 keep sender = null.

alter table inbox_items add column if not exists sender text;
