-- BriefCheck database schema
-- Deals, messages, terms, rate cards, outcome log. One row per real thing,
-- every term keeps the source message so the quote check stays auditable.

create table if not exists deals (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid references auth.users(id) on delete cascade,
  is_demo boolean not null default false,
  client_name text not null,
  app_source text not null check (app_source in ('whatsapp', 'instagram', 'xiaohongshu', 'paste')),
  status text not null default 'active' check (status in ('active', 'archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists messages (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references deals(id) on delete cascade,
  sender text not null check (sender in ('creator', 'client')),
  sent_at timestamptz not null,
  body text not null,
  is_redacted boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists messages_deal_time on messages (deal_id, sent_at);

create table if not exists terms (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references deals(id) on delete cascade,
  kind text not null check (kind in ('deliverable', 'fee', 'deadline', 'revisions', 'usage_rights', 'payment_date', 'other')),
  description text not null,
  -- exact words quoted from the source message; the quote check compares this
  quote text not null,
  source_message_id uuid not null references messages(id) on delete cascade,
  status text not null default 'unclear' check (status in ('proposed', 'agreed', 'rejected', 'unclear')),
  amount numeric,
  updated_by text not null default 'ai' check (updated_by in ('ai', 'creator')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists terms_deal on terms (deal_id);

create table if not exists rate_cards (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references deals(id) on delete cascade,
  item text not null,                -- e.g. "XHS video", "Douyin video", "raw files"
  amount numeric not null check (amount >= 0),
  created_at timestamptz not null default now()
);

create table if not exists outcome_log (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references deals(id) on delete cascade,
  flag_kind text not null,           -- description of the flagged change
  amount_at_risk numeric not null,
  outcome text not null check (outcome in ('pushed_back', 're_priced', 'accepted')),
  acted_on boolean not null default false,
  created_at timestamptz not null default now()
);

-- Explicit grants (some new Supabase projects do not grant table privileges
-- to the service role by default; without this the API gets 42501).
grant all on public.deals, public.messages, public.terms, public.rate_cards, public.outcome_log to service_role, anon, authenticated;

-- Row-level security: a deal is visible to its owner; demo deals (owner null)
-- are readable by anyone through the anon key.
alter table deals enable row level security;
alter table messages enable row level security;
alter table terms enable row level security;
alter table rate_cards enable row level security;
alter table outcome_log enable row level security;

create policy "owner manages deals" on deals
  for all using (owner_id = auth.uid()) with check (owner_id = auth.uid() or is_demo);
create policy "demo deals are public" on deals
  for select using (is_demo);

create policy "owner manages messages" on messages
  for all using (exists (select 1 from deals d where d.id = deal_id and d.owner_id = auth.uid()))
  with check (exists (select 1 from deals d where d.id = deal_id and (d.owner_id = auth.uid() or d.is_demo)));
create policy "demo messages are public" on messages
  for select using (exists (select 1 from deals d where d.id = deal_id and d.is_demo));

create policy "owner manages terms" on terms
  for all using (exists (select 1 from deals d where d.id = deal_id and d.owner_id = auth.uid()))
  with check (exists (select 1 from deals d where d.id = deal_id and (d.owner_id = auth.uid() or d.is_demo)));
create policy "demo terms are public" on terms
  for select using (exists (select 1 from deals d where d.id = deal_id and d.is_demo));

create policy "owner manages rate cards" on rate_cards
  for all using (exists (select 1 from deals d where d.id = deal_id and d.owner_id = auth.uid()))
  with check (exists (select 1 from deals d where d.id = deal_id and (d.owner_id = auth.uid() or d.is_demo)));
create policy "demo rate cards are public" on rate_cards
  for select using (exists (select 1 from deals d where d.id = deal_id and d.is_demo));

create policy "owner manages outcome log" on outcome_log
  for all using (exists (select 1 from deals d where d.id = deal_id and d.owner_id = auth.uid()))
  with check (exists (select 1 from deals d where d.id = deal_id and (d.owner_id = auth.uid() or d.is_demo)));
create policy "demo outcome log is public" on outcome_log
  for select using (exists (select 1 from deals d where d.id = deal_id and d.is_demo));
