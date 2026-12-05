-- 0010: inbox items keep the provider's own message id, so two syncs running
-- at the same time (the inbox load on her phone and laptop, or the cron sync
-- overlapping a page load) can never create the same item twice. Run once in
-- the Supabase SQL editor after 0009; until then the app retries the insert
-- without external_id, so nothing breaks.
--
-- A plain unique constraint, not a partial index: PostgREST's upsert sends
-- ON CONFLICT (connection_id, external_id) with no predicate, and Postgres
-- cannot infer a partial index from that — every WeChat sync would fail.
-- NULLs stay distinct, so rows saved before 0010 never conflict.

alter table inbox_items add column if not exists external_id text;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'inbox_items_connection_external'
  ) then
    alter table inbox_items
      add constraint inbox_items_connection_external unique (connection_id, external_id);
  end if;
end
$$;
