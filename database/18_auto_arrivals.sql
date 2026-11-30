-- =====================================================================
-- Update 19 (1 Dec 2026): arrivals worked out automatically from purchases
--  * GRN date + time kept per purchase line (from the purchase report)
--  * each order line is matched to purchases of the SAME medicine from the SAME
--    distributor at the same warehouse, after the order and within 3 days
--    (or until the medicine is ordered again):
--      all qty  -> received        some qty -> part received (short = bounced)
--      nothing after 3 days -> bounced ("bought from X" if another distributor supplied it)
--      arrives later (day 4-7) -> received (late)
--  * "Not arrived within 24 h" list
--  * team ordering speed: Admin sheet uploaded -> medicine ordered
-- Needs 17_new_software_sales.sql first.
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to re-run.
-- =====================================================================
set client_min_messages = warning;

insert into public.settings (key, value, description) values
  ('arrival_days', '3', 'A purchase within this many days after the order counts as its delivery; nothing by then = bounced'),
  ('arrival_late_days', '7', 'A delivery up to this many days after the order still turns a bounce into "received (late)"')
on conflict (key) do nothing;

alter table public.purchase_lines add column if not exists grn_at timestamptz;        -- GRN date + time (arrival)
alter table public.order_lines   add column if not exists arrived_qty numeric(10,2);  -- matched from purchases
alter table public.order_lines   add column if not exists arrived_at  timestamptz;    -- first GRN time
alter table public.order_lines   add column if not exists recv_at     timestamptz;    -- when this line was settled
alter table public.order_lines   add column if not exists other_dist_id integer references public.distributors (id);
alter table public.order_lines   add column if not exists auto        boolean not null default false;
alter table public.admin_order_lines add column if not exists done_by uuid;

-- ---------------------------------------------------------------------
-- The matching
-- ---------------------------------------------------------------------
create or replace function public.match_arrivals(p_warehouse_id integer)
returns integer language plpgsql security definer set search_path = public as $$
declare v_days integer := coalesce((select value::int from settings where key = 'arrival_days'), 3);
        v_late integer := coalesce((select value::int from settings where key = 'arrival_late_days'), 7);
        n integer;
begin
  if not public.is_staff() then raise exception 'Not allowed'; end if;

  -- order lines still being worked out: orders not received by hand or by bill no.
  create temp table if not exists _ml (order_id bigint, item_id integer, qty numeric, distributor_id integer,
                                       placed_at timestamptz, win_end timestamptz) on commit drop;
  truncate _ml;
  insert into _ml
  select o.id, ol.item_id, ol.qty, o.distributor_id, o.placed_at,
         least(o.placed_at + make_interval(days => v_late),
               coalesce((select min(o2.placed_at) from orders o2 join order_lines l2 on l2.order_id = o2.id
                         where o2.warehouse_id = o.warehouse_id and l2.item_id = ol.item_id and o2.cancelled_at is null
                           and o2.placed_at > o.placed_at), 'infinity'))
  from orders o join order_lines ol on ol.order_id = o.id
  where o.warehouse_id = p_warehouse_id and o.cancelled_at is null
    and coalesce(o.received_source, 'auto') = 'auto'
    and o.placed_at >= now() - make_interval(days => v_late + 3);

  -- purchases of the medicine after the order and before the window closes
  create temp table if not exists _mm (order_id bigint, item_id integer, got numeric, first_at timestamptz,
                                       last_at timestamptz, last_day date, other integer) on commit drop;
  truncate _mm;
  insert into _mm
  select m.order_id, m.item_id,
         sum(pl.qty) filter (where pl.distributor_id = m.distributor_id),
         min(pl.grn_at) filter (where pl.distributor_id = m.distributor_id),
         max(pl.grn_at) filter (where pl.distributor_id = m.distributor_id),
         max(pl.purchase_date) filter (where pl.distributor_id = m.distributor_id),
         min(pl.distributor_id) filter (where pl.distributor_id <> m.distributor_id)
  from _ml m
  join purchase_lines pl on pl.warehouse_id = p_warehouse_id and pl.item_id = m.item_id
   and ((pl.grn_at is not null and pl.grn_at >= m.placed_at - interval '10 minutes' and pl.grn_at < m.win_end)
     or (pl.grn_at is null and pl.purchase_date >= (m.placed_at at time zone 'Asia/Kolkata')::date
                           and pl.purchase_date <= (m.win_end at time zone 'Asia/Kolkata')::date))
  group by m.order_id, m.item_id;

  update order_lines ol set
    auto = true,
    arrived_qty = coalesce(mm.got, 0),
    arrived_at = mm.first_at,
    other_dist_id = case when coalesce(mm.got, 0) = 0 then mm.other end,
    -- settled: something arrived, or the window is over
    recv_at = case when coalesce(mm.got, 0) > 0
                   then coalesce(mm.last_at, ((mm.last_day + 1)::timestamp at time zone 'Asia/Kolkata') - interval '1 second')
                   when now() > m.placed_at + make_interval(days => v_days) then m.placed_at + make_interval(days => v_days) end,
    supplied_qty = case when coalesce(mm.got, 0) > 0 or now() > m.placed_at + make_interval(days => v_days)
                        then least(coalesce(mm.got, 0), ol.qty) end,
    bounced = (coalesce(mm.got, 0) > 0 or now() > m.placed_at + make_interval(days => v_days)) and coalesce(mm.got, 0) < ol.qty
  from _ml m left join _mm mm on mm.order_id = m.order_id and mm.item_id = m.item_id
  where ol.order_id = m.order_id and ol.item_id = m.item_id;
  get diagnostics n = row_count;

  -- an order is received when every line is settled
  update orders o set
    received_at = x.done_at, received_source = case when x.done_at is null then null else 'auto' end,
    arrived_at = x.first_at, arrival_source = case when x.first_at is not null then 'purchase upload' end
  from (select ol.order_id, case when bool_and(ol.recv_at is not null) then max(ol.recv_at) end as done_at,
               min(ol.arrived_at) as first_at
        from order_lines ol where ol.order_id in (select distinct order_id from _ml) group by ol.order_id) x
  where o.id = x.order_id and coalesce(o.received_source, 'auto') = 'auto';
  return n;
end $$;

-- staff can refresh it (used when the lists open)
create or replace function public.refresh_arrivals(p_warehouse_id integer)
returns integer language plpgsql security definer set search_path = public as $$
declare w integer; n integer := 0;
begin
  if not public.is_staff() then raise exception 'Not allowed'; end if;
  for w in select id from warehouses where active and (p_warehouse_id is null or id = p_warehouse_id) loop
    n := n + public.match_arrivals(w);
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------------
-- Not arrived within the target (24 h)
-- ---------------------------------------------------------------------
create or replace function public.not_arrived(p_warehouse_id integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_h numeric := coalesce((select value::numeric from settings where key = 'tat_target_hours'), 24);
        v_days integer := coalesce((select value::int from settings where key = 'arrival_days'), 3);
begin
  if not public.is_staff() then raise exception 'Not allowed'; end if;
  perform public.refresh_arrivals(p_warehouse_id);
  return jsonb_build_object(
    'hours', v_h, 'days', v_days,
    'upto', coalesce((select jsonb_object_agg(warehouse_id, upto) from (
               select warehouse_id, max(coalesce(grn_at, ((purchase_date + 1)::timestamp at time zone 'Asia/Kolkata') - interval '1 second')) as upto
               from purchase_lines where p_warehouse_id is null or warehouse_id = p_warehouse_id group by warehouse_id) u), '{}'::jsonb),
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
          'order_id', o.id, 'no', o.order_no, 'wh', o.warehouse_id, 'item_id', ol.item_id, 'name', i.name, 'pack', i.pack_size,
          'qty', ol.qty, 'arrived', coalesce(ol.arrived_qty, 0), 'dist', d.name, 'placed', o.placed_at, 'expected', o.expected_at,
          'by', (select coalesce(nullif(full_name, ''), email) from profiles where user_id = o.placed_by))
        order by o.placed_at)
      from orders o join order_lines ol on ol.order_id = o.id join items i on i.id = ol.item_id
      left join distributors d on d.id = o.distributor_id
      where o.cancelled_at is null and o.received_at is null
        and (p_warehouse_id is null or o.warehouse_id = p_warehouse_id)
        and o.placed_at <= now() - make_interval(secs => (v_h * 3600)::integer)
        and o.placed_at >= now() - interval '30 days'
        and ol.recv_at is null), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------
-- Team ordering speed: Admin order sheet uploaded -> medicine ordered
-- ---------------------------------------------------------------------
create or replace function public.team_speed(p_warehouse_id integer, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'Not allowed'; end if;
  return jsonb_build_object(
    'uploads', coalesce((
      select jsonb_agg(jsonb_build_object('id', u.id, 'wh', u.warehouse_id, 'at', u.created_at, 'by', u.by_name, 'file', u.file_name,
               'lines', x.lines, 'ordered', x.ordered, 'avg_h', x.avg_h, 'max_h', x.max_h, 'last', x.last) order by u.created_at desc)
      from admin_order_uploads u
      join (select l.upload_id, count(*) as lines, count(*) filter (where l.done_at is not null) as ordered,
                   round(avg(extract(epoch from l.done_at - l.created_at) / 3600)::numeric, 2) as avg_h,
                   round(max(extract(epoch from l.done_at - l.created_at) / 3600)::numeric, 2) as max_h, max(l.done_at) as last
            from admin_order_lines l where l.removed_at is null or l.done_at is not null group by l.upload_id) x on x.upload_id = u.id
      where (p_warehouse_id is null or u.warehouse_id = p_warehouse_id)
        and u.created_at >= p_from::timestamp at time zone 'Asia/Kolkata' and u.created_at < (p_to + 1)::timestamp at time zone 'Asia/Kolkata'), '[]'::jsonb),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object('by', p.n, 'lines', y.lines, 'avg_h', y.avg_h, 'max_h', y.max_h) order by y.avg_h)
      from (select l.done_by, count(*) as lines,
                   round(avg(extract(epoch from l.done_at - l.created_at) / 3600)::numeric, 2) as avg_h,
                   round(max(extract(epoch from l.done_at - l.created_at) / 3600)::numeric, 2) as max_h
            from admin_order_lines l
            where l.done_at is not null and l.done_by is not null and (p_warehouse_id is null or l.warehouse_id = p_warehouse_id)
              and l.created_at >= p_from::timestamp at time zone 'Asia/Kolkata' and l.created_at < (p_to + 1)::timestamp at time zone 'Asia/Kolkata'
            group by l.done_by) y
      join (select user_id, coalesce(nullif(full_name, ''), email) as n from profiles) p on p.user_id = y.done_by), '[]'::jsonb));
end $$;

create or replace function public.import_purchase_batch(p_upload_id bigint, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_wh integer; v_total integer; v_bad integer; v_lines integer; v_saved integer; v_matched integer := 0; m record;
begin
  if not public.has_role('admin', 'manager', 'purchase') then raise exception 'Not allowed'; end if;
  select warehouse_id into v_wh from purchase_uploads where id = p_upload_id and status = 'running';
  if v_wh is null then raise exception 'Upload % is not open', p_upload_id; end if;

  create temp table _pr on commit drop as
  select nullif(r ->> 'd', '')::date as d, nullif(trim(r ->> 'b'), '') as b,
         nullif(regexp_replace(trim(r ->> 's'), '\s+', ' ', 'g'), '') as s,
         nullif(trim(r ->> 'n'), '') as n, coalesce(trim(r ->> 'p'), '') as p,
         nullif(r ->> 'q', '')::numeric as q, nullif(r ->> 'a', '')::numeric as a,
         nullif(r ->> 't', '')::timestamptz as t
  from jsonb_array_elements(p_rows) r;
  select count(*) into v_total from _pr;
  select count(*) into v_bad from _pr where d is null or b is null or s is null or n is null or q is null or q <= 0;
  delete from _pr where d is null or b is null or s is null or n is null or q is null or q <= 0;

  insert into distributors (name)
  select distinct on (public.norm_text(s)) s from _pr
  on conflict ((public.norm_text(name))) do nothing;
  insert into items (name, pack_size)
  select distinct on (public.norm_text(n) || '|' || public.norm_text(p)) n, p from _pr
  on conflict (norm_key) do nothing;

  create temp table _pg on commit drop as
  select min(r.d) as d, r.b, ds.id as distributor_id, i.id as item_id, sum(r.q) as q, sum(r.a) as a, min(r.t) as t
  from _pr r
  join distributors ds on public.norm_text(ds.name) = public.norm_text(r.s)
  join items i on i.norm_key = public.norm_text(r.n) || '|' || public.norm_text(r.p)
  group by r.b, ds.id, i.id;
  select count(*) into v_lines from _pg;

  with ins as (
    insert into purchase_lines (warehouse_id, purchase_date, bill_no, distributor_id, item_id, qty, amount, upload_id, grn_at)
    select v_wh, d, b, distributor_id, item_id, q, a, p_upload_id, t from _pg
    on conflict do nothing returning 1)
  select count(*) into v_saved from ins;

  for m in
    select o.id as order_id, g.b, g.distributor_id, min(g.t) as t
    from (select b, distributor_id, min(t) as t from _pg group by b, distributor_id) g
    join orders o on o.warehouse_id = v_wh and o.distributor_id = g.distributor_id and o.cancelled_at is null
     and (public.norm_text(o.invoice_no) = public.norm_text(g.b) or public.norm_text(o.challan_no) = public.norm_text(g.b))
    group by o.id, g.b, g.distributor_id
  loop
    perform public.receive_order(m.order_id,
      (select coalesce(jsonb_agg(jsonb_build_object('item_id', ol.item_id, 'supplied',
                coalesce((select sum(pl.qty) from purchase_lines pl where pl.warehouse_id = v_wh and pl.distributor_id = m.distributor_id
                          and pl.bill_no = m.b and pl.item_id = ol.item_id), 0))), '[]'::jsonb)
       from order_lines ol where ol.order_id = m.order_id),
      'purchase upload', m.t);
    v_matched := v_matched + 1;
  end loop;

  -- orders without a matching bill no.: match by distributor + medicine + time
  perform public.match_arrivals(v_wh);

  update purchase_uploads set
    rows_in_file = rows_in_file + v_total, rows_saved = rows_saved + v_saved,
    rows_already = rows_already + (v_lines - v_saved), rows_skipped = rows_skipped + v_bad,
    orders_matched = orders_matched + v_matched,
    first_date = least(first_date, (select min(d) from _pg)), last_date = greatest(last_date, (select max(d) from _pg))
  where id = p_upload_id;
  return jsonb_build_object('rows', v_total, 'saved', v_saved, 'already', v_lines - v_saved, 'skipped', v_bad, 'matched', v_matched);
end $$;

create or replace function public.place_orders(p_warehouse_id integer, p_note text, p_lines jsonb, p_expected jsonb default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_d integer; v_id bigint; v_no text; v_out jsonb := '[]'::jsonb; v_blocked text;
begin
  if not public.has_role('admin', 'purchase') then raise exception 'Only Admin or Purchase Team can place orders'; end if;
  if exists (select 1 from jsonb_array_elements(p_lines) l where nullif(l ->> 'distributor_id', '') is null) then
    raise exception 'Choose a distributor for every medicine';
  end if;
  select string_agg(i.name, ', ') into v_blocked
  from jsonb_array_elements(p_lines) l
  join item_blocks b on b.item_id = (l ->> 'item_id')::integer and b.warehouse_id = p_warehouse_id
  join items i on i.id = b.item_id
  where (l ->> 'qty')::numeric > 0;
  if v_blocked is not null then raise exception 'Blocked by Admin, untick to continue: %', v_blocked; end if;
  for v_d in select distinct (l ->> 'distributor_id')::integer from jsonb_array_elements(p_lines) l order by 1 loop
    v_no := public.next_order_no(p_warehouse_id);
    insert into orders (warehouse_id, distributor_id, placed_by, note, order_no, expected_at)
    values (p_warehouse_id, v_d, auth.uid(), nullif(trim(p_note), ''), v_no,
            nullif(coalesce(p_expected, '{}'::jsonb) ->> v_d::text, '')::timestamptz)
    returning id into v_id;
    insert into order_lines (order_id, item_id, qty, suggested_qty)
    select v_id, (l ->> 'item_id')::integer, sum((l ->> 'qty')::numeric), max(nullif(l ->> 'suggested', '')::numeric)
    from jsonb_array_elements(p_lines) l
    where (l ->> 'distributor_id')::integer = v_d and (l ->> 'qty')::numeric > 0
    group by 2;
    update orders set lines = (select count(*) from order_lines where order_id = v_id),
                      total_qty = (select coalesce(sum(qty), 0) from order_lines where order_id = v_id)
    where id = v_id;
    v_out := v_out || jsonb_build_object('order_id', v_id, 'distributor_id', v_d, 'order_no', v_no);
  end loop;
  update admin_order_lines set done_at = now(), done_by = auth.uid()
  where warehouse_id = p_warehouse_id and done_at is null and removed_at is null
    and item_id in (select (l ->> 'item_id')::integer from jsonb_array_elements(p_lines) l where (l ->> 'qty')::numeric > 0);
  return v_out;
end $$;

create or replace function public.on_order(p_warehouse_id integer)
returns table (item_id integer, open_qty numeric, today_qty numeric, last_at timestamptz,
               last_qty numeric, last_by text, last_distributor text, last_received boolean, last_order_no text,
               recv_after_stock numeric, bounce_qty numeric, bounce_dist_id integer, bounce_dist text, bounce_at timestamptz)
language sql stable security definer set search_path = public as $$
  with stock_at as (
    select max(created_at) as t from stock_uploads where warehouse_id = p_warehouse_id
  ), l as (
    select ol.item_id, ol.qty, ol.supplied_qty, ol.bounced, o.id as order_id, o.order_no, o.placed_at,
           coalesce(ol.recv_at, o.received_at) as received_at,
           o.distributor_id, o.placed_by, ol.other_dist_id
    from orders o
    join order_lines ol on ol.order_id = o.id
    where o.warehouse_id = p_warehouse_id and o.cancelled_at is null
      and o.placed_at >= now() - make_interval(days => greatest(
            coalesce((select value::int from settings where key = 'order_open_days'), 2),
            coalesce((select value::int from settings where key = 'bounce_days'), 3), 1) + 7)
  ), latest as (
    -- the most recent order line per medicine
    select distinct on (item_id) * from l order by item_id, placed_at desc
  )
  select l.item_id,
         sum(l.qty) filter (where l.received_at is null and l.placed_at >= now() - make_interval(days => greatest(
            coalesce((select value::int from settings where key = 'order_open_days'), 2), 1))),
         sum(l.qty) filter (where (l.placed_at at time zone 'Asia/Kolkata')::date = (now() at time zone 'Asia/Kolkata')::date),
         max(l.placed_at),
         max(lt.qty), max(p.full_name) filter (where l.order_id = lt.order_id), max(d.name) filter (where l.order_id = lt.order_id),
         bool_or(lt.received_at is not null), max(lt.order_no),
         -- supplied quantities received after the latest stock upload
         coalesce(sum(coalesce(l.supplied_qty, l.qty)) filter (where l.received_at > (select t from stock_at)), 0),
         -- the latest line bounced (fully or partly) and not re-ordered since
         max(lt.qty - coalesce(lt.supplied_qty, lt.qty)) filter (where lt.bounced and lt.other_dist_id is null and coalesce(lt.received_at, lt.placed_at) >= now() - make_interval(days =>
             coalesce((select value::int from settings where key = 'bounce_days'), 3))),
         max(lt.distributor_id) filter (where lt.bounced),
         max(bd.name) filter (where lt.bounced),
         max(lt.received_at) filter (where lt.bounced)
  from l
  join latest lt on lt.item_id = l.item_id
  left join profiles p on p.user_id = lt.placed_by
  left join distributors d on d.id = lt.distributor_id
  left join distributors bd on bd.id = lt.distributor_id
  where public.is_staff()
  group by l.item_id
$$;

create or replace function public.tat_report(p_warehouse_id integer, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  if not public.is_staff() then raise exception 'Not allowed'; end if;
  with o as (
    select o.* from orders o
    where o.cancelled_at is null and (p_warehouse_id is null or o.warehouse_id = p_warehouse_id)
      and o.placed_at >= p_from::timestamp at time zone 'Asia/Kolkata'
      and o.placed_at <  (p_to + 1)::timestamp at time zone 'Asia/Kolkata'
  ), pn as (select user_id, coalesce(nullif(full_name, ''), email) as n from profiles)
  select jsonb_build_object(
    'target', coalesce((select value::numeric from settings where key = 'tat_target_hours'), 24),
    'bounce_target', coalesce((select value::numeric from settings where key = 'tat_bounce_hours'), 4),
    'orders', coalesce((select jsonb_agg(jsonb_build_object(
        'id', o.id, 'no', o.order_no, 'wh', o.warehouse_id, 'dist_id', o.distributor_id, 'dist', d.name,
        'placed', o.placed_at, 'expected', o.expected_at, 'arrived', o.arrived_at, 'received', o.received_at,
        'rsource', o.received_source, 'asource', o.arrival_source, 'lines', o.lines,
        'bounced', (select count(*) from order_lines ol where ol.order_id = o.id and ol.bounced),
        'by', (select n from pn where pn.user_id = o.placed_by)) order by o.placed_at)
      from o left join distributors d on d.id = o.distributor_id), '[]'::jsonb),
    'bounces', coalesce((select jsonb_agg(jsonb_build_object(
        'item', i.name, 'pack', i.pack_size, 'wh', o.warehouse_id, 'no', o.order_no, 'dist', d.name,
        'short', ol.qty - coalesce(ol.supplied_qty, 0),
        'at', coalesce(ol.recv_at, o.arrived_at, o.received_at),
        'other', (select name from distributors where id = ol.other_dist_id), 'arrived_qty', ol.arrived_qty,
        're_at', r.placed_at, 're_no', r.order_no, 're_dist', r.dist, 're_by', r.by) order by coalesce(ol.recv_at, o.arrived_at, o.received_at))
      from o join order_lines ol on ol.order_id = o.id and ol.bounced
      join items i on i.id = ol.item_id left join distributors d on d.id = o.distributor_id
      left join lateral (
        select o2.placed_at, o2.order_no, d2.name as dist, (select n from pn where pn.user_id = o2.placed_by) as by
        from order_lines l2 join orders o2 on o2.id = l2.order_id left join distributors d2 on d2.id = o2.distributor_id
        where l2.item_id = ol.item_id and o2.warehouse_id = o.warehouse_id and o2.id <> o.id
          and o2.cancelled_at is null and o2.placed_at > o.placed_at
        order by o2.placed_at limit 1) r on true), '[]'::jsonb))
  into v;
  return v;
end $$;

revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;

select 'Update 19 installed' as result;
