-- Update 35 (SQL 32): ARRANGEMENT app (orderrapid.github.io/ops/)
-- Same login as the purchase app. Its own tables (ops_*) — it does not change purchase data.
-- New roles: pilot (picks medicines up from distributors) and store (warehouse team of one area).
--
-- A customer order line from the Rio "Distributor Items" export moves through these steps
-- (ops_lines.stage = the step it is WAITING for):
--   2 purchase check  → 3 order from distributor → 4 assign pickup → 5 pilot picks up
--   → 6 warehouse check → 7 waiting for the order's other medicines → 8 call customer
--   → 9 hand to picker team → 10 handed over (closes when it leaves the Rio list = billed)
-- A short medicine needs proof that the customer was told (call / WhatsApp screenshot).
-- Safe to re-run.
set client_min_messages = warning;

-- ---------------- roles ----------------
do $$
declare c text;
begin
  for c in select conname from pg_constraint where conrelid = 'public.profiles'::regclass and contype = 'c'
             and pg_get_constraintdef(oid) ilike '%role%' loop
    execute format('alter table public.profiles drop constraint %I', c);
  end loop;
end $$;
alter table public.profiles add constraint profiles_role_check
  check (role in ('pending', 'admin', 'manager', 'purchase', 'pilot', 'store'));
alter table public.profiles add column if not exists ops_warehouse_id integer references public.warehouses (id);

create or replace function public.ops_member() returns boolean language sql stable as $$
  select public.has_role('admin', 'manager', 'purchase', 'pilot', 'store') $$;
create or replace function public.ops_office() returns boolean language sql stable as $$
  select public.has_role('admin', 'manager', 'purchase') $$;
create or replace function public.ops_me_name() returns text language sql stable security definer set search_path = public as $$
  select coalesce(nullif(full_name, ''), email) from profiles where user_id = auth.uid() $$;

-- ---------------- tables ----------------
create table if not exists public.ops_settings (
  key   text primary key,
  value jsonb not null
);
insert into public.ops_settings (key, value) values
  ('targets', '{"check":30,"inform":30,"order":60,"assign":60,"pickup":360,"arrival":60,"call":30,"dispatch":30,"not_billed":120}'),
  ('go_live', to_jsonb(current_date)),
  ('wa_some', to_jsonb('Namaste {customer}, this is RapidSurge {store}. Sorry, {medicines} is currently short in the market. The rest of your order is available. Shall we send the remaining medicines? Please reply Yes or No.'::text)),
  ('wa_all',  to_jsonb('Namaste {customer}, this is RapidSurge {store}. Sorry, {medicines} is currently short in the market, so we are unable to send your order this time. For any query call {phone}.'::text)),
  ('store_phone', '{}')
on conflict (key) do nothing;

create table if not exists public.ops_uploads (
  id bigint generated always as identity primary key,
  warehouse_id integer not null references public.warehouses (id),
  file_name text, rows integer, new_lines integer, gone_lines integer, skipped_old integer,
  by_name text, created_at timestamptz not null default now()
);

create table if not exists public.ops_pickups (
  id bigint generated always as identity primary key,
  warehouse_id integer not null references public.warehouses (id),
  distributor_id integer references public.distributors (id),
  pilot_id uuid,
  porter text,
  assigned_at timestamptz not null default now(), assigned_by text,
  picked_at timestamptz, picked_by text,
  bill_path text,
  note text
);

create table if not exists public.ops_lines (
  id bigint generated always as identity primary key,
  warehouse_id integer not null references public.warehouses (id),
  order_no text not null,
  item_key text not null,
  customer text, phone text,
  item_name text not null, pack text, qty numeric, rx boolean default false,
  unit_price numeric, line_total numeric,
  scheduled_at timestamptz, rio_created_at timestamptz, rio_dist text,
  first_seen timestamptz not null default now(), last_seen timestamptz not null default now(),
  in_rio boolean not null default true, gone_at timestamptz,
  stage smallint not null default 2,
  status text not null default 'open' check (status in ('open', 'short', 'done', 'cancelled', 'short_closed')),
  -- 2 purchase check
  check_result text, checked_at timestamptz, checked_by text,
  -- short: tell the customer, with proof
  wa_opened_at timestamptz, inform_method text, proof_path text, proof_deleted boolean default false,
  informed_at timestamptz, informed_by text, proof_status text, proof_note text,
  customer_reply text, reply_at timestamptz,
  -- 3 order
  distributor_id integer references public.distributors (id), order_via text, ordered_at timestamptz, ordered_by text,
  -- 4/5 pickup
  pickup_id bigint references public.ops_pickups (id) on delete set null, assigned_at timestamptz,
  picked_qty numeric, picked_at timestamptz, pickup_short numeric,
  -- 6 warehouse check
  arrival_result text, arrival_note text, arrived_at timestamptz, arrived_by text,
  -- 7/8 ready + call
  ready_at timestamptz, call_tries integer not null default 0, last_call_at timestamptz,
  call_result text, called_at timestamptz, called_by text,
  -- 9 hand to picker team
  dispatched_at timestamptz, dispatched_by text,
  -- problems / closing
  problem text, problem_note text, problem_at timestamptz, problem_by text,
  closed_at timestamptz, close_reason text,
  unique (warehouse_id, order_no, item_key)
);
create index if not exists ops_lines_open on public.ops_lines (warehouse_id, status, stage);
create index if not exists ops_lines_order on public.ops_lines (warehouse_id, order_no);
create index if not exists ops_lines_pickup on public.ops_lines (pickup_id);

-- one row per step done: who, when, how long it waited, the target → performance
create table if not exists public.ops_events (
  id bigint generated always as identity primary key,
  line_id bigint references public.ops_lines (id) on delete cascade,
  warehouse_id integer,
  step text not null,
  user_id uuid default auth.uid(), by_name text,
  start_at timestamptz, done_at timestamptz not null default now(),
  target_min integer,
  info jsonb
);
create index if not exists ops_events_done on public.ops_events (done_at);

alter table public.ops_settings enable row level security;
alter table public.ops_uploads enable row level security;
alter table public.ops_pickups enable row level security;
alter table public.ops_lines enable row level security;
alter table public.ops_events enable row level security;
drop policy if exists ops_settings_read on public.ops_settings;
create policy ops_settings_read on public.ops_settings for select to authenticated using (public.ops_member());
drop policy if exists ops_uploads_read on public.ops_uploads;
create policy ops_uploads_read on public.ops_uploads for select to authenticated using (public.ops_member());
-- everything else is read through the functions below

-- files: short proofs + pickup bills (kept 15 days). Only on Supabase (storage schema).
do $$
begin
  if exists (select 1 from information_schema.schemata where schema_name = 'storage') then
    insert into storage.buckets (id, name, public) values ('ops-files', 'ops-files', false) on conflict (id) do nothing;
    drop policy if exists ops_files_read on storage.objects;
    create policy ops_files_read on storage.objects for select to authenticated using (bucket_id = 'ops-files' and public.ops_member());
    drop policy if exists ops_files_add on storage.objects;
    create policy ops_files_add on storage.objects for insert to authenticated with check (bucket_id = 'ops-files' and public.ops_member());
    drop policy if exists ops_files_del on storage.objects;
    create policy ops_files_del on storage.objects for delete to authenticated using (bucket_id = 'ops-files' and public.ops_member());
  end if;
end $$;

-- ---------------- helpers ----------------
create or replace function public.ops_target(p_key text) returns integer language sql stable security definer set search_path = public as $$
  select coalesce((select (value ->> p_key)::integer from ops_settings where key = 'targets'), 60) $$;

create or replace function public.ops_log(p_line bigint, p_step text, p_start timestamptz, p_info jsonb default null)
returns void language sql security definer set search_path = public as $$
  insert into ops_events (line_id, warehouse_id, step, by_name, start_at, target_min, info)
  select p_line, (select warehouse_id from ops_lines where id = p_line), p_step, public.ops_me_name(), p_start, public.ops_target(p_step), p_info $$;

-- an order is ready when none of its open lines still waits for steps 2–6
create or replace function public.ops_mark_ready(p_wh integer, p_order text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from ops_lines where warehouse_id = p_wh and order_no = p_order and status in ('open', 'short') and stage < 7)
     or not exists (select 1 from ops_lines where warehouse_id = p_wh and order_no = p_order and status = 'open' and stage = 7) then
    return;
  end if;
  update ops_lines set stage = 8, ready_at = now() where warehouse_id = p_wh and order_no = p_order and status = 'open' and stage = 7;
end $$;

-- ---------------- start-up data for the app ----------------
create or replace function public.ops_bootstrap()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.ops_member() then raise exception 'Your role does not use the Arrangement app'; end if;
  return jsonb_build_object(
    'me', (select jsonb_build_object('id', user_id, 'name', coalesce(nullif(full_name, ''), email), 'role', role, 'area', ops_warehouse_id)
           from profiles where user_id = auth.uid()),
    'settings', (select jsonb_object_agg(key, value) from ops_settings),
    'warehouses', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name), '[]') from warehouses where active),
    'distributors', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name), '[]') from distributors
                     where active and (merged_into is null)),
    'pilots', (select coalesce(jsonb_agg(jsonb_build_object('id', user_id, 'name', coalesce(nullif(full_name, ''), email), 'area', ops_warehouse_id)
               order by full_name), '[]') from profiles where role = 'pilot' and active));
end $$;

-- ---------------- Rio upload ----------------
-- p_rows: [{o: order no, c: customer, ph: phone, n: item, p: pack, q: qty, rx: bool, up, lt, sch: iso|null, cr: iso, d: distributor}]
create or replace function public.ops_import(p_warehouse_id integer, p_file text, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_live date; v_new integer; v_old integer; v_gone integer; v_back integer; v_up bigint; v_closed integer;
begin
  if not public.has_role('admin', 'manager', 'purchase', 'store') then raise exception 'Not allowed to upload'; end if;
  v_live := (select (value #>> '{}')::date from ops_settings where key = 'go_live');

  create temp table _r on commit drop as
  select trim(r ->> 'o') o, nullif(trim(r ->> 'c'), '') c, nullif(regexp_replace(coalesce(r ->> 'ph', ''), '\D', '', 'g'), '') ph,
         trim(r ->> 'n') n, coalesce(trim(r ->> 'p'), '') p, nullif(r ->> 'q', '')::numeric q, coalesce((r ->> 'rx')::boolean, false) rx,
         nullif(r ->> 'up', '')::numeric up, nullif(r ->> 'lt', '')::numeric lt,
         nullif(r ->> 'sch', '')::timestamptz sch, nullif(r ->> 'cr', '')::timestamptz cr, nullif(trim(r ->> 'd'), '') d,
         public.norm_text(trim(r ->> 'n')) || '|' || public.norm_text(coalesce(trim(r ->> 'p'), '')) k
  from jsonb_array_elements(p_rows) r
  where nullif(trim(r ->> 'o'), '') is not null and nullif(trim(r ->> 'n'), '') is not null;
  if not exists (select 1 from _r) then raise exception 'No order lines found in the file'; end if;

  select count(*) into v_old from _r where cr is not null and (cr at time zone 'Asia/Kolkata')::date < v_live
    and not exists (select 1 from ops_lines l where l.warehouse_id = p_warehouse_id and l.order_no = _r.o and l.item_key = _r.k);
  delete from _r where cr is not null and (cr at time zone 'Asia/Kolkata')::date < v_live
    and not exists (select 1 from ops_lines l where l.warehouse_id = p_warehouse_id and l.order_no = _r.o and l.item_key = _r.k);

  -- same line twice in one file: keep one (add the qty)
  create temp table _u on commit drop as
  select o, k, max(c) c, max(ph) ph, max(n) n, max(p) p, sum(q) q, bool_or(rx) rx, max(up) up, sum(lt) lt, max(sch) sch, min(cr) cr, max(d) d
  from _r group by o, k;

  select count(*) into v_back from ops_lines l join _u on l.warehouse_id = p_warehouse_id and l.order_no = _u.o and l.item_key = _u.k
  where not l.in_rio;
  update ops_lines l set customer = coalesce(_u.c, l.customer), phone = coalesce(_u.ph, l.phone), qty = coalesce(_u.q, l.qty),
         rx = _u.rx, unit_price = coalesce(_u.up, l.unit_price), line_total = coalesce(_u.lt, l.line_total),
         scheduled_at = _u.sch, rio_dist = coalesce(_u.d, l.rio_dist), last_seen = now(), in_rio = true, gone_at = null
  from _u where l.warehouse_id = p_warehouse_id and l.order_no = _u.o and l.item_key = _u.k;

  with ins as (
    insert into ops_lines (warehouse_id, order_no, item_key, customer, phone, item_name, pack, qty, rx, unit_price, line_total,
                           scheduled_at, rio_created_at, rio_dist)
    select p_warehouse_id, o, k, c, ph, n, nullif(p, ''), q, rx, up, lt, sch, cr, d from _u
    where not exists (select 1 from ops_lines l where l.warehouse_id = p_warehouse_id and l.order_no = _u.o and l.item_key = _u.k)
    returning 1)
  select count(*) into v_new from ins;

  -- not in this file any more: billed (after hand-over) or to be checked (before)
  with g as (
    update ops_lines l set in_rio = false, gone_at = now()
    where l.warehouse_id = p_warehouse_id and l.in_rio and l.status in ('open', 'short')
      and not exists (select 1 from _u where _u.o = l.order_no and _u.k = l.item_key)
    returning 1)
  select count(*) into v_gone from g;
  with c as (
    update ops_lines set status = 'done', closed_at = now(), close_reason = 'billed'
    where warehouse_id = p_warehouse_id and status = 'open' and stage = 10 and not in_rio
    returning 1)
  select count(*) into v_closed from c;

  insert into ops_uploads (warehouse_id, file_name, rows, new_lines, gone_lines, skipped_old, by_name)
  values (p_warehouse_id, p_file, jsonb_array_length(p_rows), v_new, v_gone, v_old, public.ops_me_name()) returning id into v_up;
  return jsonb_build_object('new', v_new, 'gone', v_gone, 'closed', v_closed, 'back', v_back, 'old', v_old, 'lines', (select count(*) from _u));
end $$;

-- ---------------- board ----------------
-- open lines (all areas or one) + lines closed in the last p_days days
create or replace function public.ops_board(p_warehouse_id integer default null, p_days integer default 0)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_me profiles; v_wh integer;
begin
  if not public.ops_member() then raise exception 'Not allowed'; end if;
  select * into v_me from profiles where user_id = auth.uid();
  v_wh := case when v_me.role = 'store' then v_me.ops_warehouse_id else p_warehouse_id end;
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.warehouse_id, x.order_no, x.id) from (
    select l.*, pk.pilot_id, pk.porter, pk.picked_at as pk_picked_at, pk.bill_path,
           (select coalesce(nullif(full_name, ''), email) from profiles where user_id = pk.pilot_id) as pilot_name,
           d.name as dist_name
    from ops_lines l
    left join ops_pickups pk on pk.id = l.pickup_id
    left join distributors d on d.id = l.distributor_id
    where (v_wh is null or l.warehouse_id = v_wh)
      and (v_me.role <> 'pilot' or pk.pilot_id = auth.uid())
      and (l.status in ('open', 'short') or l.closed_at > now() - make_interval(days => greatest(p_days, 0)) or
           (p_days = 0 and l.closed_at > (current_date::timestamp at time zone 'Asia/Kolkata')))) x), '[]'::jsonb);
end $$;

-- ---------------- step actions (each takes the line ids it acts on) ----------------
create or replace function public.ops_check(p_ids bigint[], p_result text)
returns void language plpgsql security definer set search_path = public as $$
declare l ops_lines;
begin
  if not public.ops_office() then raise exception 'Only the purchase team can do the purchase check'; end if;
  if p_result not in ('available', 'short') then raise exception 'Bad result'; end if;
  for l in select * from ops_lines where id = any(p_ids) and status = 'open' and stage = 2 loop
    update ops_lines set check_result = p_result, checked_at = now(), checked_by = public.ops_me_name(),
           stage = case when p_result = 'available' then 3 else 2 end,
           status = case when p_result = 'short' then 'short' else 'open' end
    where id = l.id;
    perform public.ops_log(l.id, 'check', l.first_seen, jsonb_build_object('result', p_result));
  end loop;
end $$;

-- back to "available" (e.g. marked short by mistake, or a short found later)
create or replace function public.ops_undo_short(p_ids bigint[])
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.ops_office() then raise exception 'Not allowed'; end if;
  update ops_lines set status = 'open', stage = 3, check_result = 'available'
  where id = any(p_ids) and status = 'short' and informed_at is null;
end $$;

create or replace function public.ops_wa_opened(p_ids bigint[])
returns void language sql security definer set search_path = public as $$
  update ops_lines set wa_opened_at = coalesce(wa_opened_at, now()) where id = any(p_ids) and public.ops_office() $$;

-- proof that the customer was told about the short medicines; p_reply: send_remaining | cancel | no_reply
create or replace function public.ops_inform(p_ids bigint[], p_method text, p_proof text, p_reply text)
returns void language plpgsql security definer set search_path = public as $$
declare l ops_lines; v_order text; v_wh integer;
begin
  if not public.ops_office() then raise exception 'Only the purchase team can do this'; end if;
  if p_method not in ('call', 'whatsapp') then raise exception 'Choose call or WhatsApp'; end if;
  if nullif(p_proof, '') is null then raise exception 'The screenshot is compulsory'; end if;
  if p_reply not in ('send_remaining', 'cancel', 'no_reply') then raise exception 'Choose the customer''s reply'; end if;
  for l in select * from ops_lines where id = any(p_ids) and status = 'short' loop
    update ops_lines set inform_method = p_method, proof_path = p_proof, proof_deleted = false, proof_status = null, proof_note = null,
           informed_at = now(), informed_by = public.ops_me_name(),
           customer_reply = p_reply, reply_at = case when p_reply <> 'no_reply' then now() end,
           status = case when p_reply = 'no_reply' then 'short' else 'short_closed' end,
           closed_at = case when p_reply <> 'no_reply' then now() end,
           close_reason = case when p_reply <> 'no_reply' then 'short' end
    where id = l.id;
    if l.informed_at is null then perform public.ops_log(l.id, 'inform', l.checked_at, jsonb_build_object('method', p_method, 'reply', p_reply)); end if;
    v_order := l.order_no; v_wh := l.warehouse_id;
  end loop;
  if p_reply = 'cancel' and v_order is not null then
    update ops_lines set status = 'cancelled', closed_at = now(), close_reason = 'customer cancelled'
    where warehouse_id = v_wh and order_no = v_order and status = 'open';
  end if;
  if v_order is not null then perform public.ops_mark_ready(v_wh, v_order); end if;
end $$;

-- the customer answered later (after "no reply")
create or replace function public.ops_reply(p_ids bigint[], p_reply text)
returns void language plpgsql security definer set search_path = public as $$
declare v_order text; v_wh integer;
begin
  if not public.ops_office() then raise exception 'Not allowed'; end if;
  if p_reply not in ('send_remaining', 'cancel') then raise exception 'Bad reply'; end if;
  select order_no, warehouse_id into v_order, v_wh from ops_lines where id = any(p_ids) limit 1;
  update ops_lines set customer_reply = p_reply, reply_at = now(), status = 'short_closed', closed_at = now(), close_reason = 'short'
  where id = any(p_ids) and status = 'short' and informed_at is not null;
  if p_reply = 'cancel' then
    update ops_lines set status = 'cancelled', closed_at = now(), close_reason = 'customer cancelled'
    where warehouse_id = v_wh and order_no = v_order and status = 'open';
  end if;
  perform public.ops_mark_ready(v_wh, v_order);
end $$;

create or replace function public.ops_order(p_ids bigint[], p_distributor_id integer, p_via text)
returns void language plpgsql security definer set search_path = public as $$
declare l ops_lines;
begin
  if not public.ops_office() then raise exception 'Only the purchase team can do this'; end if;
  if p_distributor_id is null then raise exception 'Choose the distributor'; end if;
  for l in select * from ops_lines where id = any(p_ids) and status = 'open' and stage = 3 loop
    update ops_lines set distributor_id = p_distributor_id, order_via = nullif(p_via, ''), ordered_at = now(), ordered_by = public.ops_me_name(), stage = 4
    where id = l.id;
    perform public.ops_log(l.id, 'order', l.checked_at, jsonb_build_object('distributor', p_distributor_id, 'via', p_via));
  end loop;
end $$;

-- one pickup per area + distributor; p_pilot or p_porter
create or replace function public.ops_assign(p_ids bigint[], p_pilot uuid, p_porter text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare g record; v_pk bigint; v_n integer := 0; l ops_lines;
begin
  if not public.ops_office() then raise exception 'Only the purchase team can assign pickups'; end if;
  if p_pilot is null and nullif(trim(p_porter), '') is null then raise exception 'Choose a pilot or type the porter'; end if;
  for g in select warehouse_id, distributor_id from ops_lines where id = any(p_ids) and status = 'open' and stage = 4 group by 1, 2 loop
    insert into ops_pickups (warehouse_id, distributor_id, pilot_id, porter, assigned_by)
    values (g.warehouse_id, g.distributor_id, p_pilot, nullif(trim(p_porter), ''), public.ops_me_name()) returning id into v_pk;
    for l in select * from ops_lines where id = any(p_ids) and status = 'open' and stage = 4
               and warehouse_id = g.warehouse_id and distributor_id is not distinct from g.distributor_id loop
      update ops_lines set pickup_id = v_pk, assigned_at = now(), stage = 5 where id = l.id;
      perform public.ops_log(l.id, 'assign', l.ordered_at, jsonb_build_object('pickup', v_pk));
      v_n := v_n + 1;
    end loop;
  end loop;
  return jsonb_build_object('lines', v_n);
end $$;

-- change the pilot of a pickup not yet picked up
create or replace function public.ops_reassign(p_pickup bigint, p_pilot uuid, p_porter text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.ops_office() then raise exception 'Not allowed'; end if;
  update ops_pickups set pilot_id = p_pilot, porter = nullif(trim(p_porter), ''), assigned_by = public.ops_me_name()
  where id = p_pickup and picked_at is null;
end $$;

-- pilot picked up; p_got = {"line id": qty got}
create or replace function public.ops_picked(p_pickup bigint, p_got jsonb, p_bill text)
returns void language plpgsql security definer set search_path = public as $$
declare pk ops_pickups; l ops_lines; v_got numeric;
begin
  select * into pk from ops_pickups where id = p_pickup;
  if not found then raise exception 'Pickup not found'; end if;
  if not (public.ops_office() or (public.has_role('pilot') and pk.pilot_id = auth.uid())) then raise exception 'This pickup is not yours'; end if;
  update ops_pickups set picked_at = now(), picked_by = public.ops_me_name(), bill_path = nullif(p_bill, '') where id = p_pickup;
  for l in select * from ops_lines where pickup_id = p_pickup and status = 'open' and stage = 5 loop
    v_got := coalesce(nullif(p_got ->> l.id::text, '')::numeric, l.qty);
    if v_got <= 0 then
      -- nothing came: back to the purchase team to order again or mark short
      update ops_lines set picked_qty = 0, picked_at = now(), pickup_short = l.qty, stage = 3, pickup_id = null,
             problem = 'pickup short', problem_note = 'Not given by the distributor', problem_at = now(), problem_by = public.ops_me_name()
      where id = l.id;
    else
      update ops_lines set picked_qty = v_got, picked_at = now(), pickup_short = nullif(greatest(coalesce(l.qty, v_got) - v_got, 0), 0), stage = 6
      where id = l.id;
    end if;
    perform public.ops_log(l.id, 'pickup', l.assigned_at, jsonb_build_object('got', v_got, 'qty', l.qty));
  end loop;
end $$;

-- warehouse check: ok | wrong
create or replace function public.ops_arrival(p_ids bigint[], p_result text, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare l ops_lines; v_me profiles;
begin
  select * into v_me from profiles where user_id = auth.uid();
  if not (public.ops_office() or v_me.role = 'store') then raise exception 'Not allowed'; end if;
  if p_result not in ('ok', 'wrong') then raise exception 'Bad result'; end if;
  for l in select * from ops_lines where id = any(p_ids) and status = 'open' and stage = 6
             and (v_me.role <> 'store' or warehouse_id = v_me.ops_warehouse_id) loop
    update ops_lines set arrival_result = p_result, arrival_note = nullif(trim(p_note), ''), arrived_at = now(), arrived_by = public.ops_me_name(),
           stage = case when p_result = 'ok' then 7 else 3 end,
           pickup_id = case when p_result = 'ok' then pickup_id end,
           problem = case when p_result = 'wrong' then 'wrong medicine' else problem end,
           problem_note = case when p_result = 'wrong' then nullif(trim(p_note), '') else problem_note end,
           problem_at = case when p_result = 'wrong' then now() else problem_at end,
           problem_by = case when p_result = 'wrong' then public.ops_me_name() else problem_by end
    where id = l.id;
    perform public.ops_log(l.id, 'arrival', l.picked_at, jsonb_build_object('result', p_result));
    perform public.ops_mark_ready(l.warehouse_id, l.order_no);
  end loop;
end $$;

-- call the customer: collect | deliver | no_answer (no answer = call again later)
create or replace function public.ops_call(p_ids bigint[], p_result text)
returns void language plpgsql security definer set search_path = public as $$
declare l ops_lines; v_me profiles;
begin
  select * into v_me from profiles where user_id = auth.uid();
  if not (public.ops_office() or v_me.role = 'store') then raise exception 'Not allowed'; end if;
  if p_result not in ('collect', 'deliver', 'no_answer') then raise exception 'Bad result'; end if;
  for l in select * from ops_lines where id = any(p_ids) and status = 'open' and stage = 8
             and (v_me.role <> 'store' or warehouse_id = v_me.ops_warehouse_id) loop
    if p_result = 'no_answer' then
      update ops_lines set call_tries = call_tries + 1, last_call_at = now() where id = l.id;
    else
      update ops_lines set call_tries = call_tries + 1, last_call_at = now(), call_result = p_result,
             called_at = now(), called_by = public.ops_me_name(), stage = 9 where id = l.id;
      perform public.ops_log(l.id, 'call', l.ready_at, jsonb_build_object('result', p_result, 'tries', l.call_tries + 1));
    end if;
  end loop;
end $$;

create or replace function public.ops_dispatch(p_ids bigint[])
returns void language plpgsql security definer set search_path = public as $$
declare l ops_lines; v_me profiles;
begin
  select * into v_me from profiles where user_id = auth.uid();
  if not (public.ops_office() or v_me.role = 'store') then raise exception 'Not allowed'; end if;
  for l in select * from ops_lines where id = any(p_ids) and status = 'open' and stage = 9
             and (v_me.role <> 'store' or warehouse_id = v_me.ops_warehouse_id) loop
    update ops_lines set dispatched_at = now(), dispatched_by = public.ops_me_name(), stage = 10,
           status = case when not in_rio then 'done' else 'open' end,
           closed_at = case when not in_rio then now() end, close_reason = case when not in_rio then 'billed' end
    where id = l.id;
    perform public.ops_log(l.id, 'dispatch', l.called_at, null);
  end loop;
end $$;

-- anyone: report a problem (customer cancelled closes the line)
create or replace function public.ops_problem(p_ids bigint[], p_reason text, p_note text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.ops_member() then raise exception 'Not allowed'; end if;
  if nullif(trim(p_reason), '') is null then raise exception 'Choose the problem'; end if;
  update ops_lines set problem = p_reason, problem_note = nullif(trim(p_note), ''), problem_at = now(), problem_by = public.ops_me_name(),
         status = case when p_reason = 'Customer cancelled' then 'cancelled' else status end,
         closed_at = case when p_reason = 'Customer cancelled' then now() else closed_at end,
         close_reason = case when p_reason = 'Customer cancelled' then 'customer cancelled' else close_reason end
  where id = any(p_ids) and status in ('open', 'short');
  insert into ops_events (line_id, warehouse_id, step, by_name, info)
  select id, warehouse_id, 'problem', public.ops_me_name(), jsonb_build_object('reason', p_reason, 'note', p_note) from ops_lines where id = any(p_ids);
end $$;

create or replace function public.ops_clear_problem(p_ids bigint[])
returns void language sql security definer set search_path = public as $$
  update ops_lines set problem = null, problem_note = null where id = any(p_ids) and public.ops_office() $$;

-- close by hand (e.g. gone from Rio = cancelled / billed)
create or replace function public.ops_close(p_ids bigint[], p_reason text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.ops_office() then raise exception 'Not allowed'; end if;
  update ops_lines set status = case when p_reason ilike '%cancel%' then 'cancelled' else 'done' end, closed_at = now(), close_reason = p_reason
  where id = any(p_ids) and status in ('open', 'short');
end $$;

-- ---------------- proofs (Admin / Manager) ----------------
create or replace function public.ops_proofs(p_days integer default 15)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.has_role('admin', 'manager') then raise exception 'Only Admin or Manager'; end if;
  return coalesce((select jsonb_agg(x order by x->>'informed_at' desc) from (
    select jsonb_build_object('order_no', order_no, 'warehouse_id', warehouse_id, 'customer', customer, 'phone', phone,
             'ids', jsonb_agg(id), 'items', jsonb_agg(item_name || coalesce(' ×' || trim(to_char(qty, 'FM999990.##')), '')),
             'method', max(inform_method), 'proof', max(proof_path), 'deleted', bool_or(proof_deleted),
             'informed_at', max(informed_at), 'by', max(informed_by), 'reply', max(customer_reply),
             'status', max(proof_status), 'note', max(proof_note)) x
    from ops_lines where informed_at > now() - make_interval(days => p_days)
    group by warehouse_id, order_no, customer, phone, proof_path) s), '[]'::jsonb);
end $$;

create or replace function public.ops_reject_proof(p_ids bigint[], p_note text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.has_role('admin', 'manager') then raise exception 'Only Admin or Manager'; end if;
  update ops_lines set proof_status = 'rejected', proof_note = nullif(trim(p_note), ''),
         status = 'short', closed_at = null, close_reason = null
  where id = any(p_ids) and proof_path is not null;
end $$;

-- files older than 15 days: the app deletes them from storage, then forgets them here
create or replace function public.ops_old_files()
returns jsonb language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  if not public.ops_member() then return '[]'; end if;
  select coalesce(jsonb_agg(p), '[]') into v from (
    select proof_path p from ops_lines where proof_path is not null and not proof_deleted and informed_at < now() - interval '15 days'
    union select bill_path from ops_pickups where bill_path is not null and picked_at < now() - interval '15 days') s;
  update ops_lines set proof_deleted = true where proof_path is not null and informed_at < now() - interval '15 days';
  update ops_pickups set bill_path = null where bill_path is not null and picked_at < now() - interval '15 days';
  return v;
end $$;

-- ---------------- settings (Admin) ----------------
create or replace function public.ops_save_setting(p_key text, p_value jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.has_role('admin') then raise exception 'Only Admin can change settings'; end if;
  if p_key not in ('targets', 'go_live', 'wa_some', 'wa_all', 'store_phone') then raise exception 'Unknown setting'; end if;
  insert into ops_settings (key, value) values (p_key, p_value) on conflict (key) do update set value = excluded.value;
end $$;

-- ---------------- performance ----------------
create or replace function public.ops_performance(p_from date, p_to date, p_warehouse_id integer default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_me profiles;
begin
  if not public.ops_member() then raise exception 'Not allowed'; end if;
  select * into v_me from profiles where user_id = auth.uid();
  return coalesce((select jsonb_agg(x) from (
    select e.by_name as person, e.user_id, e.step, count(*) as done,
           round(avg(extract(epoch from e.done_at - e.start_at) / 60)::numeric, 1) as avg_min,
           count(*) filter (where e.start_at is not null and e.done_at - e.start_at <= make_interval(mins => e.target_min)) as on_time,
           count(*) filter (where e.start_at is not null) as timed
    from ops_events e
    where e.done_at >= (p_from::timestamp at time zone 'Asia/Kolkata') and e.done_at < ((p_to + 1)::timestamp at time zone 'Asia/Kolkata')
      and (p_warehouse_id is null or e.warehouse_id = p_warehouse_id)
      and (public.has_role('admin', 'manager') or e.user_id = auth.uid())
    group by 1, 2, 3) x), '[]'::jsonb);
end $$;

revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;

select 'Update 35 installed' as result;
