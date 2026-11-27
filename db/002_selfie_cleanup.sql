-- Punch photos are deleted 90 days after the punch. The punch record itself stays.
-- A nightly job calls the att-cleanup edge function, which removes the files and clears selfie_path.
create table private.att_secrets (k text primary key, v text not null);
revoke all on private.att_secrets from public, anon, authenticated;
insert into private.att_secrets(k, v) values ('cleanup', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''));

create or replace function public.att_cleanup_ok(p text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from private.att_secrets where k = 'cleanup' and v = p)
$$;
revoke all on function public.att_cleanup_ok(text) from public, anon, authenticated;
grant execute on function public.att_cleanup_ok(text) to service_role;

create or replace function private.att_run_cleanup() returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://zcnthnhdwdtxalijrcik.supabase.co/functions/v1/att-cleanup',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-att-token', (select v from private.att_secrets where k = 'cleanup')),
    body := '{}'::jsonb)
$$;
revoke all on function private.att_run_cleanup() from public, anon, authenticated;

-- 21:30 UTC = 3:00 am IST, every night
select cron.schedule('attendance-selfie-cleanup', '30 21 * * *', 'select private.att_run_cleanup()');
