-- 0003: channels — connections, conversations, inbox items, channel events.
-- Run once in the Supabase SQL editor after 0002.
--
-- Additive only: nothing existing is dropped. Only the service-role key
-- touches these tables, so they get RLS with no policies (denies all direct
-- access; the API routes check ownership in code, as with deals).

create table if not exists connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider in ('instagram', 'whatsapp_business', 'wechat')),
  external_account_id text not null,
  display_name text,
  -- provider token, sealed with CONNECTION_SECRET (AES-256-GCM); never sent to the browser
  token_encrypted text,
  token_expires_at timestamptz,
  sync_cursor text,
  last_synced_at timestamptz,
  status text not null default 'active' check (status in ('active', 'error', 'revoked')),
  provider_customer_id text,
  created_at timestamptz not null default now(),
  unique (provider, external_account_id)
);

-- one row per external conversation the sync has seen
create table if not exists conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  connection_id uuid not null references connections(id) on delete cascade,
  external_id text not null,
  peer_name text,
  peer_handle text,
  peer_follows boolean,
  follows_peer boolean,
  last_message_at timestamptz,
  -- 'pending' until she answers the consent card; 'no' means never read, never stored
  consent text not null default 'pending' check (consent in ('pending', 'yes', 'no')),
  deal_id uuid references deals(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (connection_id, external_id)
);

-- things she sent to her own WeChat ClawBot, waiting to be assigned to a deal
create table if not exists inbox_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  connection_id uuid not null references connections(id) on delete cascade,
  kind text check (kind in ('text', 'image', 'file')),
  masked_text text not null,
  assigned_deal_id uuid references deals(id) on delete set null,
  created_at timestamptz not null default now()
);

-- webhook idempotency: (source, event_id) drops retries before any work runs
create table if not exists channel_events (
  source text,
  event_id text,
  created_at timestamptz not null default now(),
  primary key (source, event_id)
);

-- channel messages keep the provider's message id so re-syncs skip them
alter table messages add column if not exists external_id text;
create unique index if not exists messages_deal_external
  on messages (deal_id, external_id) where external_id is not null;

-- channel sync can create deals sourced from WeChat
alter table deals drop constraint if exists deals_app_source_check;
alter table deals add constraint deals_app_source_check
  check (app_source in ('whatsapp', 'instagram', 'xiaohongshu', 'paste', 'wechat'));

alter table connections enable row level security;
alter table conversations enable row level security;
alter table inbox_items enable row level security;
alter table channel_events enable row level security;

-- no policies: with RLS on and no policies, every role except service_role
-- (which bypasses RLS) is denied everything
grant all on public.connections, public.conversations, public.inbox_items, public.channel_events
  to service_role;
