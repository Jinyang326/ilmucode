-- 0007: signals for "is this person a brand?" on inbox cards, and the
-- optional first-message check. Run once in the Supabase SQL editor after 0006.
--
-- Only public profile signals and the AI's yes/no + short reason are kept;
-- a pending chat's message text is never stored.

alter table conversations add column if not exists peer_verified boolean;
alter table conversations add column if not exists peer_followers integer;
-- true when Instagram's business discovery finds the account (a business or creator account)
alter table conversations add column if not exists peer_professional boolean;
-- brand / agency words found in the name, username or bio, e.g. ["agency","official"]
alter table conversations add column if not exists peer_keywords jsonb;
-- the optional first-message check (only when she turned it on): work or not, and why
alter table conversations add column if not exists prescreen_work boolean;
alter table conversations add column if not exists prescreen_reason text;

-- per-user switches; read and written only by the server (service role)
create table if not exists user_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  -- read the first message of a new chat to tell if it is work (off by default)
  prescreen boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table user_settings enable row level security;
