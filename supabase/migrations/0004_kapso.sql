-- 0004: Kapso WhatsApp column.
-- Run once in the Supabase SQL editor after 0003.
--
-- Kapso's list-messages filters only by conversation_id, and a contact can
-- get a new Kapso conversation id over time. So conversations.external_id
-- stays the peer's phone number (stable) and the latest Kapso conversation
-- id is kept here, updated on every event.

alter table conversations add column if not exists provider_conversation_id text;
