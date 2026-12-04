-- 0009: is a fee term an add-on price (an extra story, raw files, more
-- photos, rush delivery) on top of the main fee, rather than a new offer for
-- the same work? The model sets it during extraction (default false, so fee
-- rows saved before are the main fee line). Run once in the Supabase SQL
-- editor after 0008.

alter table terms add column if not exists addon boolean not null default false;
