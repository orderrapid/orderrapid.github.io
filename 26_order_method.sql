-- Update 27: how orders were placed, Admin's suggested distributor vs the one ordered,
-- PO No. (the order number), and the invoice no. filled in from purchases

alter table public.orders add column if not exists method text;
alter table public.orders add column if not exists method_note text;
alter table public.orders add column if not exists invoice_auto boolean not null default false;
alter table public.order_lines add column if not exists sugg_dist_id integer references public.distributors (id);

-- the old 4-argument version would make calls ambiguous
drop function if exists public.place_orders(integer, text, jsonb, jsonb);

create or replace function public.place_orders(p_warehouse_id integer, p_note text, p_lines jsonb, p_expected jsonb default null, p_methods jsonb default null)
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
  -- how each distributor's order was placed: call / pharmarack / excel / software / other
  if exists (select distinct (l ->> 'distributor_id') as d from jsonb_array_elements(p_lines) l
             where coalesce(p_methods -> (l ->> 'distributor_id') ->> 'm', '') not in ('call', 'pharmarack', 'excel', 'software', 'other')) then
    raise exception 'Choose how each order was placed (Call / Pharmarack / Excel sheet shared / Distributor software / Other). If you do not see this choice, press Ctrl + Shift + R.';
  end if;
  for v_d in select distinct (l ->> 'distributor_id')::integer from jsonb_array_elements(p_lines) l order by 1 loop
    v_no := public.next_order_no(p_warehouse_id);
    insert into orders (warehouse_id, distributor_id, placed_by, note, order_no, expected_at, method, method_note)
    values (p_warehouse_id, v_d, auth.uid(), nullif(trim(p_note), ''), v_no,
            nullif(coalesce(p_expected, '{}'::jsonb) ->> v_d::text, '')::timestamptz,
            p_methods -> v_d::text ->> 'm', nullif(trim(p_methods -> v_d::text ->> 'note'), ''))
    returning id into v_id;
    insert into order_lines (order_id, item_id, qty, suggested_qty, sugg_dist_id)
    select v_id, (l ->> 'item_id')::integer, sum((l ->> 'qty')::numeric), max(nullif(l ->> 'suggested', '')::numeric),
           max(nullif(l ->> 'sugg_dist', '')::integer)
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
                                       last_at timestamptz, last_day date, other integer, bill text, bill_day date) on commit drop;
  truncate _mm;
  insert into _mm
  select m.order_id, m.item_id,
         sum(pl.qty) filter (where pl.distributor_id = m.distributor_id),
         min(pl.grn_at) filter (where pl.distributor_id = m.distributor_id),
         max(pl.grn_at) filter (where pl.distributor_id = m.distributor_id),
         max(pl.purchase_date) filter (where pl.distributor_id = m.distributor_id),
         min(pl.distributor_id) filter (where pl.distributor_id <> m.distributor_id),
         min(pl.bill_no) filter (where pl.distributor_id = m.distributor_id),
         min(pl.purchase_date) filter (where pl.distributor_id = m.distributor_id)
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

  -- the distributor's invoice no. from the matched purchase bill, when the team has not written one
  update orders o set invoice_no = x.bill, invoice_date = x.d, invoice_auto = true, refs_updated_at = now()
  from (select order_id, min(bill) as bill, min(bill_day) as d from _mm where bill is not null group by order_id) x
  where o.id = x.order_id and o.invoice_no is null and o.cancelled_at is null;
  return n;
end $$;

create or replace function public.set_order_refs(p_order_id bigint, p_challan text, p_invoice text, p_invoice_date date)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.has_role('admin', 'purchase') then raise exception 'Only Admin or Purchase Team can edit invoice / challan'; end if;
  update orders set
    challan_no = nullif(trim(p_challan), ''),
    invoice_no = nullif(trim(p_invoice), ''),
    invoice_date = case when nullif(trim(p_invoice), '') is null then null else coalesce(p_invoice_date, current_date) end,
    invoice_auto = false, refs_updated_at = now(), refs_updated_by = auth.uid()
  where id = p_order_id;
  if not found then raise exception 'Order not found'; end if;
end $$;

-- ---------------------------------------------------------------- reports (everyone)
-- Admin's suggested distributor vs the distributor the medicine was ordered from
create or replace function public.report_suggested_given(p_warehouse_id integer, p_from date, p_to date)
returns jsonb language sql stable security definer set search_path = public as $$
  with l as (
    select o.order_no, o.placed_at, o.placed_by, o.distributor_id as given, ol.sugg_dist_id as sugg, i.name, i.pack_size, ol.qty
    from orders o join order_lines ol on ol.order_id = o.id join items i on i.id = ol.item_id
    where public.is_staff() and o.warehouse_id = p_warehouse_id and o.cancelled_at is null and ol.sugg_dist_id is not null
      and o.placed_at >= (p_from::timestamp at time zone 'Asia/Kolkata') and o.placed_at < ((p_to + 1)::timestamp at time zone 'Asia/Kolkata')
  )
  select jsonb_build_object(
    'total', (select count(*) from l), 'followed', (select count(*) from l where given = sugg),
    'people', coalesce((select jsonb_agg(jsonb_build_object('name', coalesce(p.full_name, 'Unknown'), 'lines', x.n, 'followed', x.f) order by x.n desc)
                        from (select placed_by, count(*) as n, count(*) filter (where given = sugg) as f from l group by 1) x
                        left join profiles p on p.user_id = x.placed_by), '[]'::jsonb),
    'changed', coalesce((select jsonb_agg(jsonb_build_object('no', l.order_no, 'at', l.placed_at, 'by', p.full_name, 'name', l.name, 'pack', l.pack_size,
                          'qty', l.qty, 'sugg', ds.name, 'given', dg.name) order by l.placed_at desc)
                        from l left join profiles p on p.user_id = l.placed_by
                        left join distributors ds on ds.id = l.sugg left join distributors dg on dg.id = l.given
                        where l.given <> l.sugg), '[]'::jsonb))
$$;

-- Orders by how they were placed (and by person), with time to arrival
create or replace function public.report_order_methods(p_warehouse_id integer, p_from date, p_to date)
returns jsonb language sql stable security definer set search_path = public as $$
  with o as (
    select o.*, coalesce(o.method, 'not recorded') as m
    from orders o
    where public.is_staff() and o.warehouse_id = p_warehouse_id and o.cancelled_at is null
      and o.placed_at >= (p_from::timestamp at time zone 'Asia/Kolkata') and o.placed_at < ((p_to + 1)::timestamp at time zone 'Asia/Kolkata')
  )
  select jsonb_build_object(
    'methods', coalesce((select jsonb_agg(jsonb_build_object('m', m, 'orders', n, 'medicines', meds, 'arrived', arr, 'hours', hrs) order by n desc) from (
        select m, count(*) as n, sum(lines) as meds, count(arrived_at) as arr,
               round(avg(extract(epoch from (arrived_at - placed_at)) / 3600) filter (where arrived_at >= placed_at)::numeric, 1) as hrs
        from o group by m) x), '[]'::jsonb),
    'people', coalesce((select jsonb_agg(jsonb_build_object('name', coalesce(p.full_name, 'Unknown'), 'm', x.m, 'orders', x.n, 'medicines', x.meds) order by p.full_name, x.n desc) from (
        select placed_by, m, count(*) as n, sum(lines) as meds from o group by 1, 2) x left join profiles p on p.user_id = x.placed_by), '[]'::jsonb))
$$;

revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;
