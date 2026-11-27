-- Mulmul Attendance: tables, rules and functions. Lives in the Mulmul Threads project (accounts come from Threads).
-- Everything is prefixed att_ and nothing existing is changed.

-- ---------- tables ----------
create table public.att_stores (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  code text,
  lat double precision,
  lng double precision,
  radius_m integer not null default 150 check (radius_m between 20 and 5000),
  enforce_fence boolean not null default true,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.att_shifts (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  start_time time not null,
  end_time time not null,
  grace_min integer not null default 10 check (grace_min between 0 and 240),
  full_day_min integer not null default 480 check (full_day_min > 0),
  half_day_min integer not null default 240 check (half_day_min > 0),
  ot_after_min integer not null default 30 check (ot_after_min >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  check (end_time > start_time),
  check (half_day_min <= full_day_min)
);

create table public.att_employees (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  emp_code text,
  store_id uuid references public.att_stores(id),
  shift_id uuid references public.att_shifts(id),
  role text not null default 'staff' check (role in ('staff','manager','hr')),
  weekly_off smallint check (weekly_off between 0 and 6),   -- 0 = Sunday
  joined_on date,
  left_on date,              -- last working day; days after it are not counted
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index att_employees_store on public.att_employees(store_id);
create index att_employees_shift on public.att_employees(shift_id);

create table public.att_punches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.att_employees(user_id) on delete cascade,
  store_id uuid references public.att_stores(id),
  kind text not null check (kind in ('in','out')),
  at timestamptz not null default now(),
  work_date date not null,
  lat double precision,
  lng double precision,
  accuracy_m double precision,
  distance_m double precision,
  in_fence boolean,
  selfie_path text unique,
  source text not null default 'self' check (source in ('self','manual')),
  note text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
create index att_punches_user_day on public.att_punches(user_id, work_date);
create index att_punches_store_day on public.att_punches(store_id, work_date);
create index att_punches_created_by on public.att_punches(created_by);

create table public.att_leave_types (
  code text primary key,
  name text not null,
  paid boolean not null default true,
  yearly_quota numeric,          -- null = not tracked
  active boolean not null default true,
  sort integer not null default 0
);

create table public.att_leaves (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.att_employees(user_id) on delete cascade,
  type_code text not null references public.att_leave_types(code),
  from_date date not null,
  to_date date not null,
  half_day boolean not null default false,
  reason text,
  status text not null default 'pending' check (status in ('pending','approved','rejected','cancelled')),
  decided_by uuid references public.profiles(id),
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz not null default now(),
  check (to_date >= from_date),
  check (not half_day or from_date = to_date)
);
create index att_leaves_user on public.att_leaves(user_id, from_date);
create index att_leaves_status on public.att_leaves(status);
create index att_leaves_type on public.att_leaves(type_code);
create index att_leaves_decided_by on public.att_leaves(decided_by);

create table public.att_holidays (
  id uuid primary key default gen_random_uuid(),
  day date not null,
  name text not null,
  store_id uuid references public.att_stores(id) on delete cascade,   -- null = all stores
  unique (day, store_id)
);
create index att_holidays_store on public.att_holidays(store_id);

insert into public.att_leave_types(code, name, paid, sort) values
  ('CL','Casual leave',true,1), ('SL','Sick leave',true,2), ('EL','Earned leave',true,3), ('LWP','Leave without pay',false,4);
insert into public.att_shifts(name, start_time, end_time) values ('General', '10:00', '19:00');

-- ---------- who can do what ----------
create or replace function private.att_is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_admin() or exists(
    select 1 from public.att_employees e join public.profiles p on p.id = e.user_id
    where e.user_id = (select auth.uid()) and e.active and p.active and e.role = 'hr')
$$;

create or replace function private.att_can_manage(u uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.att_is_admin() or exists(
    select 1 from public.att_employees me
    join public.profiles p on p.id = me.user_id
    join public.att_employees t on t.store_id = me.store_id
    where me.user_id = (select auth.uid()) and me.active and p.active and me.role = 'manager' and t.user_id = u)
$$;

create or replace function private.att_can_manage_txt(u text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  return private.att_can_manage(u::uuid);
exception when others then return false;
end $$;

alter table public.att_stores enable row level security;
alter table public.att_shifts enable row level security;
alter table public.att_employees enable row level security;
alter table public.att_punches enable row level security;
alter table public.att_leave_types enable row level security;
alter table public.att_leaves enable row level security;
alter table public.att_holidays enable row level security;

-- setup tables: every active person reads, attendance admins write
do $$
declare t text;
begin
  foreach t in array array['att_stores','att_shifts','att_leave_types','att_holidays'] loop
    execute format('create policy %I on public.%I for select to authenticated using ((select private.me_active()))', t||'_read', t);
    execute format('create policy %I on public.%I for insert to authenticated with check ((select private.att_is_admin()))', t||'_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using ((select private.att_is_admin())) with check ((select private.att_is_admin()))', t||'_update', t);
    execute format('create policy %I on public.%I for delete to authenticated using ((select private.att_is_admin()))', t||'_delete', t);
  end loop;
end $$;

create policy att_employees_read on public.att_employees for select to authenticated
  using (user_id = (select auth.uid()) or private.att_can_manage(user_id));
create policy att_employees_insert on public.att_employees for insert to authenticated with check ((select private.att_is_admin()));
create policy att_employees_update on public.att_employees for update to authenticated
  using ((select private.att_is_admin())) with check ((select private.att_is_admin()));
create policy att_employees_delete on public.att_employees for delete to authenticated using ((select private.att_is_admin()));

-- punches and leaves: read your own or your team's; all writes go through the functions below
create policy att_punches_read on public.att_punches for select to authenticated
  using (user_id = (select auth.uid()) or private.att_can_manage(user_id));
create policy att_leaves_read on public.att_leaves for select to authenticated
  using (user_id = (select auth.uid()) or private.att_can_manage(user_id));

revoke insert, update, delete, truncate on public.att_punches, public.att_leaves from anon, authenticated;
revoke all on public.att_stores, public.att_shifts, public.att_employees, public.att_punches, public.att_leave_types, public.att_leaves, public.att_holidays from anon;

-- ---------- selfie storage (private) ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('attendance', 'attendance', false, 300000, array['image/jpeg']);

create policy att_selfie_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'attendance' and (storage.foldername(name))[1] = (select auth.uid())::text
    and exists(select 1 from public.att_employees e where e.user_id = (select auth.uid()) and e.active));
create policy att_selfie_read on storage.objects for select to authenticated
  using (bucket_id = 'attendance' and ((storage.foldername(name))[1] = (select auth.uid())::text
    or private.att_can_manage_txt((storage.foldername(name))[1])));

-- ---------- functions ----------
create or replace function public.att_me() returns json
language plpgsql stable security definer set search_path = '' as $$
declare u uuid := auth.uid(); d date := (now() at time zone 'Asia/Kolkata')::date; out json;
begin
  if u is null or not private.me_active() then raise exception 'Sign in first'; end if;
  select json_build_object(
    'uid', u, 'now', now(), 'today', d, 'name', p.full_name, 'email', p.email,
    'is_admin', private.att_is_admin(),
    'employee', to_json(e), 'store', to_json(s), 'shift', to_json(sh),
    'punches', (select coalesce(json_agg(x order by x.at), '[]'::json) from public.att_punches x where x.user_id = u and x.work_date = d)
  ) into out
  from public.profiles p
  left join public.att_employees e on e.user_id = p.id
  left join public.att_stores s on s.id = e.store_id
  left join public.att_shifts sh on sh.id = e.shift_id
  where p.id = u;
  return out;
end $$;

create or replace function public.att_punch(p_kind text, p_lat double precision, p_lng double precision, p_acc double precision, p_selfie text)
returns public.att_punches
language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid();
  e public.att_employees; s public.att_stores; r public.att_punches;
  d date := (now() at time zone 'Asia/Kolkata')::date;
  last_kind text; dist double precision; ok boolean;
begin
  if u is null or not private.me_active() then raise exception 'Sign in first'; end if;
  select * into e from public.att_employees where user_id = u and active;
  if not found then raise exception 'You are not set up for attendance yet. Ask HR to add you.'; end if;
  if p_kind is null or p_kind not in ('in','out') then raise exception 'Unknown punch type'; end if;
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    raise exception 'Location is needed to punch. Turn on location and try again.';
  end if;
  if p_selfie is null or split_part(p_selfie, '/', 1) <> u::text
     or not exists(select 1 from storage.objects o where o.bucket_id = 'attendance' and o.name = p_selfie and o.created_at > now() - interval '5 minutes')
     or exists(select 1 from public.att_punches x where x.selfie_path = p_selfie) then
    raise exception 'A fresh selfie is needed to punch. Try again.';
  end if;

  select kind into last_kind from public.att_punches where user_id = u and work_date = d order by at desc limit 1;
  if p_kind = 'in' and last_kind = 'in' then raise exception 'You are already punched in.'; end if;
  if p_kind = 'out' and coalesce(last_kind, 'out') = 'out' then raise exception 'Punch in first.'; end if;

  select * into s from public.att_stores where id = e.store_id;
  if s.id is not null and s.lat is not null and s.lng is not null then
    dist := 6371000 * 2 * asin(least(1, sqrt(
      power(sin(radians(p_lat - s.lat) / 2), 2) +
      cos(radians(s.lat)) * cos(radians(p_lat)) * power(sin(radians(p_lng - s.lng) / 2), 2))));
    ok := dist <= s.radius_m + least(greatest(coalesce(p_acc, 0), 0), 100);
    if not ok and s.enforce_fence then
      raise exception 'You are about % m away from %. Punch from inside the store.', round(dist), s.name;
    end if;
  end if;

  insert into public.att_punches(user_id, store_id, kind, work_date, lat, lng, accuracy_m, distance_m, in_fence, selfie_path, source, created_by)
  values (u, e.store_id, p_kind, d, p_lat, p_lng, p_acc, dist, ok, p_selfie, 'self', u)
  returning * into r;
  return r;
end $$;

create or replace function public.att_manual_punch(p_user uuid, p_kind text, p_at timestamptz, p_note text)
returns public.att_punches
language plpgsql security definer set search_path = '' as $$
declare u uuid := auth.uid(); e public.att_employees; r public.att_punches;
begin
  if u is null or not private.me_active() then raise exception 'Sign in first'; end if;
  if not private.att_can_manage(p_user) or (p_user = u and not private.att_is_admin()) then
    raise exception 'You cannot add a punch for this person.';
  end if;
  if p_kind is null or p_kind not in ('in','out') then raise exception 'Unknown punch type'; end if;
  if p_at is null or p_at > now() + interval '1 minute' then raise exception 'The time cannot be in the future.'; end if;
  if p_at < now() - interval '62 days' then raise exception 'That date is too old to correct here.'; end if;
  if coalesce(btrim(p_note), '') = '' then raise exception 'Add a reason for the manual punch.'; end if;
  select * into e from public.att_employees where user_id = p_user;
  if not found then raise exception 'This person is not set up for attendance.'; end if;
  insert into public.att_punches(user_id, store_id, kind, at, work_date, source, note, created_by)
  values (p_user, e.store_id, p_kind, p_at, (p_at at time zone 'Asia/Kolkata')::date, 'manual', btrim(p_note), u)
  returning * into r;
  return r;
end $$;

create or replace function public.att_delete_punch(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.att_is_admin() then raise exception 'Only HR or an admin can remove a punch.'; end if;
  delete from public.att_punches where id = p_id;
end $$;

create or replace function public.att_leave_apply(p_type text, p_from date, p_to date, p_half boolean, p_reason text)
returns public.att_leaves
language plpgsql security definer set search_path = '' as $$
declare u uuid := auth.uid(); r public.att_leaves;
begin
  if u is null or not private.me_active() then raise exception 'Sign in first'; end if;
  if not exists(select 1 from public.att_employees where user_id = u and active) then
    raise exception 'You are not set up for attendance yet. Ask HR to add you.';
  end if;
  if not exists(select 1 from public.att_leave_types where code = p_type and active) then raise exception 'Pick a leave type.'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Check the leave dates.'; end if;
  if p_to - p_from > 60 then raise exception 'A single request can cover at most 60 days.'; end if;
  if coalesce(p_half, false) and p_from <> p_to then raise exception 'A half day can only be for a single date.'; end if;
  if exists(select 1 from public.att_leaves l where l.user_id = u and l.status in ('pending','approved')
            and l.from_date <= p_to and l.to_date >= p_from) then
    raise exception 'You already have a leave request covering these dates.';
  end if;
  insert into public.att_leaves(user_id, type_code, from_date, to_date, half_day, reason)
  values (u, p_type, p_from, p_to, coalesce(p_half, false), nullif(btrim(left(p_reason, 500)), ''))
  returning * into r;
  return r;
end $$;

create or replace function public.att_leave_decide(p_id uuid, p_approve boolean, p_note text)
returns public.att_leaves
language plpgsql security definer set search_path = '' as $$
declare u uuid := auth.uid(); r public.att_leaves;
begin
  if u is null or not private.me_active() then raise exception 'Sign in first'; end if;
  select * into r from public.att_leaves where id = p_id for update;
  if not found then raise exception 'Leave request not found.'; end if;
  if not private.att_can_manage(r.user_id) or (r.user_id = u and not private.att_is_admin()) then
    raise exception 'You cannot decide this request.';
  end if;
  if r.status <> 'pending' then raise exception 'This request is already %.', r.status; end if;
  update public.att_leaves set status = case when p_approve then 'approved' else 'rejected' end,
    decided_by = u, decided_at = now(), decision_note = nullif(btrim(left(p_note, 500)), '')
  where id = p_id returning * into r;
  return r;
end $$;

create or replace function public.att_leave_cancel(p_id uuid)
returns public.att_leaves
language plpgsql security definer set search_path = '' as $$
declare u uuid := auth.uid(); r public.att_leaves; d date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if u is null or not private.me_active() then raise exception 'Sign in first'; end if;
  select * into r from public.att_leaves where id = p_id for update;
  if not found then raise exception 'Leave request not found.'; end if;
  if private.att_is_admin() and r.status in ('pending','approved') then null;
  elsif r.user_id = u and (r.status = 'pending' or (r.status = 'approved' and r.from_date > d)) then null;
  else raise exception 'This request can no longer be cancelled. Ask HR.';
  end if;
  update public.att_leaves set status = 'cancelled', decided_by = u, decided_at = now() where id = p_id returning * into r;
  return r;
end $$;

-- One row per person per day with status, hours, late and overtime.
-- Status: P present, HD half day, SH short hours, IN working now, MP missed out-punch, L paid leave, LWP unpaid leave,
--         HL half-day leave, H holiday, WO weekly off, A absent, '' today and not punched yet.
create or replace function public.att_days(p_from date, p_to date, p_store uuid default null, p_user uuid default null)
returns table (
  user_id uuid, full_name text, emp_code text, store_id uuid, store_name text, day date, status text,
  first_in timestamptz, last_out timestamptz, worked_min integer, late_min integer, late_mark boolean, ot_min integer,
  present_units numeric, paid_leave_units numeric, unpaid_leave_units numeric, weekoff_units numeric, holiday_units numeric,
  absent_units numeric, leave_code text, out_of_fence boolean, manual boolean)
language sql stable security definer set search_path = '' as $$
with today as (select (now() at time zone 'Asia/Kolkata')::date as d),
emp as (
  select e.user_id, e.emp_code, e.store_id, e.weekly_off, e.joined_on, e.left_on, p.full_name, s.name as store_name,
         sh.start_time, sh.end_time, sh.grace_min, coalesce(sh.full_day_min, 480) as fdm, coalesce(sh.half_day_min, 240) as hdm,
         coalesce(sh.ot_after_min, 30) as otm
  from public.att_employees e
  join public.profiles p on p.id = e.user_id
  left join public.att_stores s on s.id = e.store_id
  left join public.att_shifts sh on sh.id = e.shift_id
  where (select auth.uid()) is not null
    and p_to - p_from <= 400
    and (p_store is null or e.store_id = p_store)
    and (p_user is null or e.user_id = p_user)
    and (e.user_id = (select auth.uid()) or private.att_can_manage(e.user_id))
),
grid as (
  select emp.*, g::date as day
  from emp cross join generate_series(p_from::timestamp, least(p_to, (select d from today))::timestamp, interval '1 day') g
  where (emp.joined_on is null or g::date >= emp.joined_on) and (emp.left_on is null or g::date <= emp.left_on)
),
pun as (
  select pc.user_id, pc.work_date as day,
         min(pc.at) filter (where pc.kind = 'in') as first_in,
         max(pc.at) filter (where pc.kind = 'out') as last_out_raw,
         coalesce(bool_or(pc.in_fence is false), false) as oof,
         bool_or(pc.source = 'manual') as man
  from public.att_punches pc
  where pc.work_date between p_from and p_to and pc.user_id in (select emp.user_id from emp)
  group by 1, 2
),
lv as (
  select distinct on (l.user_id, g.day) l.user_id, g.day, l.type_code, l.half_day, t.paid
  from grid g
  join public.att_leaves l on l.user_id = g.user_id and l.status = 'approved' and g.day between l.from_date and l.to_date
  join public.att_leave_types t on t.code = l.type_code
  order by l.user_id, g.day, l.half_day
),
base as (
  select g.*, pn.first_in,
         case when pn.last_out_raw > pn.first_in then pn.last_out_raw end as last_out,
         coalesce(pn.oof, false) as oof, coalesce(pn.man, false) as man,
         lv.type_code, coalesce(lv.half_day, false) as half_leave, coalesce(lv.paid, false) as paid,
         (g.weekly_off is not null and extract(dow from g.day)::int = g.weekly_off) as wo,
         exists(select 1 from public.att_holidays h where h.day = g.day and (h.store_id is null or h.store_id = g.store_id)) as hol
  from grid g
  left join pun pn on pn.user_id = g.user_id and pn.day = g.day
  left join lv on lv.user_id = g.user_id and lv.day = g.day
),
c1 as (
  select b.*,
    case when b.first_in is not null and b.last_out is not null then (extract(epoch from b.last_out - b.first_in) / 60)::int end as worked,
    (b.type_code is not null and not b.hol and not b.wo) as on_leave          -- holidays and weekly offs are not charged as leave
  from base b
),
c2 as (
  select c1.*,
    case
      when first_in is null then 0
      when last_out is null then case when on_leave and half_leave then 0.5 else 1 end   -- working now, or missed out-punch
      when on_leave and half_leave then case when worked >= hdm then 0.5 else 0 end
      when worked >= fdm then 1
      when worked >= hdm then 0.5
      else 0
    end::numeric as pu
  from c1
),
c3 as (
  select c2.*,
    case when not on_leave then 0 when half_leave then 0.5 when pu > 0 then 0 else 1 end::numeric as lu,
    case when hol then 1 - pu else 0 end::numeric as hu,
    case when wo and not hol then 1 - pu else 0 end::numeric as wu,
    case when first_in is not null and start_time is not null
         then floor(extract(epoch from ((first_in at time zone 'Asia/Kolkata')::time - start_time)) / 60)::int end as late_raw
  from c2
)
select user_id, full_name, emp_code, store_id, store_name, day,
  case
    when first_in is not null and last_out is null then case when day = (select d from today) then 'IN' else 'MP' end
    when first_in is not null and on_leave and half_leave then 'HL'
    when first_in is not null and worked >= fdm then 'P'
    when first_in is not null and worked >= hdm then 'HD'
    when first_in is not null then 'SH'
    when hol then 'H'
    when wo then 'WO'
    when on_leave and half_leave then 'HL'
    when on_leave then case when paid then 'L' else 'LWP' end
    when day = (select d from today) then ''
    else 'A'
  end as status,
  first_in, last_out, worked as worked_min,
  case when late_raw > coalesce(grace_min, 0) and not hol and not wo and not (on_leave and half_leave) then late_raw else 0 end as late_min,
  coalesce(late_raw > coalesce(grace_min, 0) and not hol and not wo and not (on_leave and half_leave), false) as late_mark,
  case when worked is not null and start_time is not null
            and worked - (extract(epoch from end_time - start_time) / 60)::int >= greatest(otm, 1)
       then worked - (extract(epoch from end_time - start_time) / 60)::int else 0 end as ot_min,
  pu as present_units,
  case when paid then lu else 0 end as paid_leave_units,
  case when paid then 0 else lu end as unpaid_leave_units,
  wu as weekoff_units, hu as holiday_units,
  case when day = (select d from today) and first_in is null then 0
       else greatest(0, 1 - pu - lu - hu - wu) end as absent_units,
  case when on_leave then type_code end as leave_code, oof as out_of_fence, man as manual
from c3
order by store_name nulls last, full_name, day
$$;

-- Monthly sheet for payroll: one row per person.
create or replace function public.att_payroll(p_from date, p_to date, p_store uuid default null)
returns table (
  user_id uuid, emp_code text, full_name text, store_name text,
  present numeric, paid_leave numeric, unpaid_leave numeric, weekly_offs numeric, holidays numeric, absent numeric,
  payable_days numeric, late_marks integer, late_minutes integer, ot_minutes integer, missed_punches integer, days_counted integer)
language sql stable security definer set search_path = '' as $$
  select d.user_id, d.emp_code, d.full_name, d.store_name,
    sum(d.present_units), sum(d.paid_leave_units), sum(d.unpaid_leave_units), sum(d.weekoff_units), sum(d.holiday_units), sum(d.absent_units),
    sum(d.present_units + d.paid_leave_units + d.weekoff_units + d.holiday_units),
    count(*) filter (where d.late_mark)::int, sum(d.late_min)::int, sum(d.ot_min)::int,
    count(*) filter (where d.status = 'MP')::int, count(*)::int
  from public.att_days(p_from, p_to, p_store, null) d
  group by d.user_id, d.emp_code, d.full_name, d.store_name
  order by d.store_name nulls last, d.full_name
$$;

-- Leave used and waiting, per type, for one year. Weekly offs and holidays inside a leave are not charged.
create or replace function public.att_leave_balance(p_user uuid default null, p_year integer default null)
returns table (code text, name text, paid boolean, yearly_quota numeric, used numeric, pending numeric)
language sql stable security definer set search_path = '' as $$
  with me as (select coalesce(p_user, (select auth.uid())) as u,
                     coalesce(p_year, extract(year from now() at time zone 'Asia/Kolkata')::int) as y),
  e as (select em.* from public.att_employees em, me where em.user_id = me.u
        and (em.user_id = (select auth.uid()) or private.att_can_manage(em.user_id))),
  days as (
    select l.type_code, l.status, case when l.half_day then 0.5 else 1 end as units
    from e join public.att_leaves l on l.user_id = e.user_id and l.status in ('approved','pending')
    cross join me
    cross join lateral generate_series(l.from_date::timestamp, l.to_date::timestamp, interval '1 day') g
    where extract(year from g) = me.y
      and not (e.weekly_off is not null and extract(dow from g)::int = e.weekly_off)
      and not exists(select 1 from public.att_holidays h where h.day = g::date and (h.store_id is null or h.store_id = e.store_id))
  )
  select t.code, t.name, t.paid, t.yearly_quota,
    coalesce((select sum(units) from days where type_code = t.code and status = 'approved'), 0),
    coalesce((select sum(units) from days where type_code = t.code and status = 'pending'), 0)
  from public.att_leave_types t
  where t.active and exists(select 1 from e)
  order by t.sort, t.code
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.att_me()',
    'public.att_punch(text, double precision, double precision, double precision, text)',
    'public.att_manual_punch(uuid, text, timestamptz, text)',
    'public.att_delete_punch(uuid)',
    'public.att_leave_apply(text, date, date, boolean, text)',
    'public.att_leave_decide(uuid, boolean, text)',
    'public.att_leave_cancel(uuid)',
    'public.att_days(date, date, uuid, uuid)',
    'public.att_payroll(date, date, uuid)',
    'public.att_leave_balance(uuid, integer)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
revoke all on function private.att_is_admin(), private.att_can_manage(uuid), private.att_can_manage_txt(text) from public, anon;
grant execute on function private.att_is_admin(), private.att_can_manage(uuid), private.att_can_manage_txt(text) to authenticated;
