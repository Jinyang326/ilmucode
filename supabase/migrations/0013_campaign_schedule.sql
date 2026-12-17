alter table public.deals
  add column if not exists shoot_date date,
  add column if not exists submission_deadline date;

notify pgrst, 'reload schema';
