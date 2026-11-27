-- Attendance-only people: store staff added from the Attendance app. They sign in to Attendance but have no Mulmul Threads
-- access (their Threads profile stays inactive). The flag lives on att_employees so only HR / admins can set it.
alter table public.att_employees add column att_only boolean not null default false;

-- Who may use Attendance: any active Threads person, or an active attendance-only person.
create or replace function private.att_user_ok() returns boolean
language sql stable security definer set search_path = '' as $$
  select private.me_active() or exists(
    select 1 from public.att_employees e where e.user_id = (select auth.uid()) and e.active and e.att_only)
$$;
revoke all on function private.att_user_ok() from public, anon;
grant execute on function private.att_user_ok() to authenticated;

create or replace function private.att_is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_admin() or exists(
    select 1 from public.att_employees e join public.profiles p on p.id = e.user_id
    where e.user_id = (select auth.uid()) and e.active and (p.active or e.att_only) and e.role = 'hr')
$$;

create or replace function private.att_can_manage(u uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.att_is_admin() or exists(
    select 1 from public.att_employees me
    join public.profiles p on p.id = me.user_id
    join public.att_employees t on t.store_id = me.store_id
    where me.user_id = (select auth.uid()) and me.active and (p.active or me.att_only) and me.role = 'manager' and t.user_id = u)
$$;

-- Every att_ function and setup-table rule that asked "is this an active Threads person" now asks "may this person use Attendance".
do $$
declare r record; t text; n int := 0;
begin
  for r in select p.oid from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'att\_%' and p.prosrc like '%private.me_active()%' loop
    execute replace(pg_get_functiondef(r.oid), 'private.me_active()', 'private.att_user_ok()'); n := n + 1;
  end loop;
  if n < 6 then raise exception 'expected to patch at least 6 functions, patched %', n; end if;
  foreach t in array array['att_stores','att_shifts','att_leave_types','att_holidays'] loop
    execute format('drop policy %I on public.%I', t||'_read', t);
    execute format('create policy %I on public.%I for select to authenticated using ((select private.att_user_ok()))', t||'_read', t);
  end loop;
end $$;

-- Names for the app. HR / admins get everyone; a store manager gets their own store; staff get themselves.
create or replace function public.att_directory()
returns table (id uuid, full_name text, email text, active boolean, att_only boolean, invited_at timestamptz, joined_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select p.id, p.full_name, p.email, p.active, coalesce(e.att_only, false), p.invited_at, p.joined_at
  from public.profiles p left join public.att_employees e on e.user_id = p.id
  where private.att_user_ok() and (
    case when private.att_is_admin() then (p.active or e.user_id is not null)
         else (p.id = (select auth.uid()) or (e.user_id is not null and private.att_can_manage(p.id))) end)
  order by p.full_name
$$;
revoke all on function public.att_directory() from public, anon;
grant execute on function public.att_directory() to authenticated;

-- Threads' sign-up trigger alerts its admins about every new account that needs approval. People invited from
-- Attendance are not waiting for Threads approval, so they are skipped. Nothing else in the trigger changes.
do $$
declare d text; d2 text;
begin
  d := pg_get_functiondef('private.handle_new_user()'::regprocedure);
  if position('att_only' in d) > 0 then return; end if;
  d2 := replace(d, 'if not ok then', 'if not ok and coalesce(new.raw_user_meta_data->>''att_only'', '''') <> ''true'' then');
  if d2 = d then raise exception 'sign-up trigger patch did not apply'; end if;
  execute d2;
end $$;
