-- 0002: writes are owner-only; the demo deal is read-only.
-- Run once in the Supabase SQL editor after supabase/schema.sql.
--
-- Why: in schema.sql the write policies also allow "or is_demo", and policies
-- apply to every role, so anyone holding the public anon key could add rows to
-- the demo deal, or create their own "demo" deal that everyone can read.
-- The app's API routes use the service-role key and check access in code
-- (src/lib/dealAccess.ts); these policies close the direct-database route.

drop policy if exists "owner manages deals" on deals;
create policy "owner manages deals" on deals
  for all using (owner_id = auth.uid())
  with check (owner_id = auth.uid() and not is_demo);

drop policy if exists "owner manages messages" on messages;
create policy "owner manages messages" on messages
  for all using (exists (select 1 from deals d where d.id = deal_id and d.owner_id = auth.uid()))
  with check (exists (select 1 from deals d where d.id = deal_id and d.owner_id = auth.uid() and not d.is_demo));

drop policy if exists "owner manages terms" on terms;
create policy "owner manages terms" on terms
  for all using (exists (select 1 from deals d where d.id = deal_id and d.owner_id = auth.uid()))
  with check (exists (select 1 from deals d where d.id = deal_id and d.owner_id = auth.uid() and not d.is_demo));

drop policy if exists "owner manages rate cards" on rate_cards;
create policy "owner manages rate cards" on rate_cards
  for all using (exists (select 1 from deals d where d.id = deal_id and d.owner_id = auth.uid()))
  with check (exists (select 1 from deals d where d.id = deal_id and d.owner_id = auth.uid() and not d.is_demo));

drop policy if exists "owner manages outcome log" on outcome_log;
create policy "owner manages outcome log" on outcome_log
  for all using (exists (select 1 from deals d where d.id = deal_id and d.owner_id = auth.uid()))
  with check (exists (select 1 from deals d where d.id = deal_id and d.owner_id = auth.uid() and not d.is_demo));

-- Deals imported before login existed have no owner. Nobody can open them in
-- the app any more; delete them, or give them an owner with:
--   update deals set owner_id = '<user id>' where owner_id is null and not is_demo;
