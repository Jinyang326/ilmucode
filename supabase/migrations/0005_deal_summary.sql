-- 0005: a short summary per deal, shown on the ledger under "RM protected".
-- Run once in the Supabase SQL editor after 0004.
--
-- Written by ILMU from the deal's stored (already masked) messages; cached
-- here and rewritten when the deal's message count changes.

alter table deals add column if not exists summary text;
-- {"fee":bool,"deliverables":bool,"deadline":bool,"usage_rights":bool,"payment":bool,"revisions":bool}
alter table deals add column if not exists summary_mentions jsonb;
alter table deals add column if not exists summary_message_count integer;
alter table deals add column if not exists summary_updated_at timestamptz;
