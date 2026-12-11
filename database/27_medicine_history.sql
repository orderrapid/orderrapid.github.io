-- Update 28: Medicine history (ledger) — everyone
-- Search a medicine, then see its sales (per day), purchases, returns, orders, arrivals,
-- bounces, stock counts, Admin sheet lines, short-in-market marks and blocks.

create index if not exists sales_lines_item_date on public.sales_lines (item_id, sale_date);
create index if not exists purchase_lines_item on public.purchase_lines (item_id);
create index if not exists order_lines_item on public.order_lines (item_id);
create index if not exists stock_lines_item on public.stock_lines (item_id);

-- Find medicines: every word must be in the name or pack
create or replace function public.search_medicines(p_q text)
returns jsonb language sql stable security definer set search_path = public as $$
  with w as (select array_agg(x) as ws from regexp_split_to_table(lower(trim(coalesce(p_q, ''))), '\s+') x where x <> ''),
  m as (
    select i.id, i.name, i.pack_size, i.manufacturer, i.status
    from items i, w
    where public.is_staff() and w.ws is not null
      and (select bool_and(lower(i.name) like '%' || x || '%' or lower(i.pack_size) like '%' || x || '%') from unnest(w.ws) x)
    limit 300
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'pack', m.pack_size, 'mfr', m.manufacturer, 'status', m.status,
           'sold90', coalesce(s.q, 0)) order by coalesce(s.q, 0) desc, m.name), '[]'::jsonb)
  from (select * from m) m
  left join (select item_id, sum(qty) as q from sales_lines
             where item_id in (select id from m) and sale_date >= current_date - 90 group by 1) s on s.item_id = m.id
$$;

-- The whole story of one medicine. p_warehouse_id null = all warehouses.
create or replace function public.medicine_history(p_item_id integer, p_warehouse_id integer, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_from timestamptz := (p_from::timestamp at time zone 'Asia/Kolkata');
  v_to   timestamptz := ((p_to + 1)::timestamp at time zone 'Asia/Kolkata');
  v_item jsonb; v_sum jsonb; v_ev jsonb; v_lps numeric;
begin
  if not public.is_staff() then raise exception 'Not allowed'; end if;
  select jsonb_build_object('id', id, 'name', name, 'pack', pack_size, 'mfr', manufacturer, 'category', category,
                            'chronic', chronic, 'status', status, 'loose_per_strip', loose_per_strip), loose_per_strip
    into v_item, v_lps from items where id = p_item_id;
  if v_item is null then raise exception 'Medicine not found'; end if;

  -- summary (not limited to the dates)
  select jsonb_build_object(
    'warehouses', coalesce((select jsonb_agg(jsonb_build_object(
        'warehouse', w.name, 'warehouse_id', w.id,
        'stock', ls.strips, 'stock_loose', ls.loose_qty, 'counted_at', ls.counted_at,
        'min', l.min_stock, 'max', l.max_stock, 'sold7', l.qty_7, 'sold30', l.qty_30, 'last_sold', l.last_sold,
        'on_order', (select sum(ol.qty) from order_lines ol join orders o on o.id = ol.order_id
                     where ol.item_id = p_item_id and o.warehouse_id = w.id and o.cancelled_at is null
                       and o.received_at is null and ol.recv_at is null and o.placed_at > now() - interval '7 days'),
        'blocked', (select by_name || coalesce(': ' || reason, '') from item_blocks b where b.item_id = p_item_id and b.warehouse_id = w.id),
        'discontinued', exists (select 1 from item_discontinued d where d.item_id = p_item_id and d.warehouse_id = w.id)) order by w.name)
      from warehouses w
      left join latest_stock ls on ls.warehouse_id = w.id and ls.item_id = p_item_id
      left join item_levels l on l.warehouse_id = w.id and l.item_id = p_item_id
      where w.active and (p_warehouse_id is null or w.id = p_warehouse_id)
        and (ls.item_id is not null or l.item_id is not null or p_warehouse_id is not null
             or exists (select 1 from sales_lines s where s.item_id = p_item_id and s.warehouse_id = w.id and s.sale_date >= current_date - 90))), '[]'::jsonb),
    'last_purchase', (select jsonb_build_object('date', p.purchase_date, 'dist', d.name, 'bill', p.bill_no, 'qty', p.qty,
                              'rate', case when p.qty > 0 then round(p.amount / p.qty, 2) end, 'warehouse', w.name)
                      from purchase_lines p join distributors d on d.id = p.distributor_id join warehouses w on w.id = p.warehouse_id
                      where p.item_id = p_item_id and (p_warehouse_id is null or p.warehouse_id = p_warehouse_id)
                      order by p.purchase_date desc, p.grn_at desc nulls last limit 1),
    'last_bounce', (select jsonb_build_object('at', coalesce(ol.recv_at, o.received_at), 'dist', d.name, 'other', od.name, 'no', o.order_no)
                    from order_lines ol join orders o on o.id = ol.order_id join distributors d on d.id = o.distributor_id
                    left join distributors od on od.id = ol.other_dist_id
                    where ol.item_id = p_item_id and ol.bounced and o.cancelled_at is null
                      and (p_warehouse_id is null or o.warehouse_id = p_warehouse_id)
                    order by coalesce(ol.recv_at, o.received_at) desc nulls last limit 1),
    'dist_lists', coalesce((select jsonb_agg(jsonb_build_object('dist', d.name, 'qty', di.last_qty, 'rate', di.last_rate,
                              'list_date', di.list_date, 'in_latest', di.last_upload_id = (select max(u.id) from dist_list_uploads u where u.distributor_id = di.distributor_id))
                              order by di.last_rate nulls last, d.name)
                            from dist_items di join distributors d on d.id = di.distributor_id
                            where di.status = 'mapped' and (di.item_id = p_item_id or p_item_id = any(di.extra_item_ids))), '[]'::jsonb)
  ) into v_sum;

  -- events in the dates
  with ev as (
    -- sales: one line per warehouse per day
    select (s.sale_date::timestamp at time zone 'Asia/Kolkata') + interval '23 hours 59 minutes' as at, 'sale' as kind, w.name as wh,
           jsonb_build_object('date', s.sale_date, 'warehouse_id', s.warehouse_id, 'bills', count(distinct s.bill_no),
                              'qty', sum(s.qty), 'amount', round(sum(coalesce(s.amount, 0)), 2)) as d
    from sales_lines s join warehouses w on w.id = s.warehouse_id
    where s.item_id = p_item_id and (p_warehouse_id is null or s.warehouse_id = p_warehouse_id)
      and s.sale_date between p_from and p_to
    group by s.sale_date, s.warehouse_id, w.name
    union all
    select coalesce(p.grn_at, (p.purchase_date::timestamp at time zone 'Asia/Kolkata') + interval '12 hours'), 'purchase', w.name,
           jsonb_build_object('date', p.purchase_date, 'grn', p.grn_at, 'dist', d.name, 'bill', p.bill_no, 'qty', p.qty,
                              'amount', p.amount, 'rate', case when p.qty > 0 then round(p.amount / p.qty, 2) end)
    from purchase_lines p join distributors d on d.id = p.distributor_id join warehouses w on w.id = p.warehouse_id
    where p.item_id = p_item_id and (p_warehouse_id is null or p.warehouse_id = p_warehouse_id)
      and p.purchase_date between p_from and p_to
    union all
    select (r.return_date::timestamp at time zone 'Asia/Kolkata') + interval '12 hours', 'return', w.name,
           jsonb_build_object('date', r.return_date, 'dist', d.name, 'ref', r.ref_no, 'loose', r.loose_qty,
                              'qty', case when v_lps > 0 then round(r.loose_qty / v_lps, 2) end)
    from purchase_returns r join distributors d on d.id = r.distributor_id join warehouses w on w.id = r.warehouse_id
    where r.item_id = p_item_id and (p_warehouse_id is null or r.warehouse_id = p_warehouse_id)
      and r.return_date between p_from and p_to
    union all
    select o.placed_at, 'order', w.name,
           jsonb_build_object('no', o.order_no, 'dist', d.name, 'by', pr.full_name, 'qty', ol.qty, 'method', o.method, 'method_note', o.method_note,
                              'sugg', sd.name, 'cancelled', o.cancelled_at is not null, 'expected', o.expected_at)
    from order_lines ol join orders o on o.id = ol.order_id join distributors d on d.id = o.distributor_id
    join warehouses w on w.id = o.warehouse_id left join profiles pr on pr.user_id = o.placed_by
    left join distributors sd on sd.id = ol.sugg_dist_id
    where ol.item_id = p_item_id and (p_warehouse_id is null or o.warehouse_id = p_warehouse_id)
      and o.placed_at >= v_from and o.placed_at < v_to
    union all
    -- what happened to each order line: arrived (in full / part / extra / late), bounced, bought from another distributor
    select coalesce(ol.arrived_at, ol.recv_at, o.received_at),
           case when ol.bounced and coalesce(ol.arrived_qty, 0) = 0 and coalesce(ol.supplied_qty, 0) = 0 then 'bounced' else 'arrived' end, w.name,
           jsonb_build_object('no', o.order_no, 'dist', d.name, 'ordered', ol.qty,
                              'got', coalesce(nullif(ol.arrived_qty, 0), ol.supplied_qty), 'other', od.name, 'source', o.received_source,
                              'hours', case when coalesce(ol.arrived_at, ol.recv_at) >= o.placed_at
                                            then round(extract(epoch from (coalesce(ol.arrived_at, ol.recv_at) - o.placed_at)) / 3600, 1) end,
                              'late', ol.arrived_at > o.placed_at + make_interval(days => coalesce((select value::int from settings where key = 'arrival_days'), 3)))
    from order_lines ol join orders o on o.id = ol.order_id join distributors d on d.id = o.distributor_id
    join warehouses w on w.id = o.warehouse_id left join distributors od on od.id = ol.other_dist_id
    where ol.item_id = p_item_id and (p_warehouse_id is null or o.warehouse_id = p_warehouse_id) and o.cancelled_at is null
      and coalesce(ol.arrived_at, ol.recv_at, o.received_at) is not null
      and coalesce(ol.arrived_at, ol.recv_at, o.received_at) >= v_from and coalesce(ol.arrived_at, ol.recv_at, o.received_at) < v_to
    union all
    select u.created_at, 'stock', w.name,
           jsonb_build_object('loose', sl.loose_qty, 'qty', case when v_lps > 0 then round(sl.loose_qty / v_lps, 2) end, 'file', u.file_name)
    from stock_lines sl join stock_uploads u on u.id = sl.upload_id join warehouses w on w.id = u.warehouse_id
    where sl.item_id = p_item_id and (p_warehouse_id is null or u.warehouse_id = p_warehouse_id)
      and u.created_at >= v_from and u.created_at < v_to
    union all
    select a.created_at, 'admin_sheet', w.name,
           jsonb_build_object('qty', a.qty, 'tag', a.tag, 'sugg', d.name, 'note', a.note, 'by', a.by_name,
                              'done', a.done_at, 'removed', a.removed_at)
    from admin_order_lines a join warehouses w on w.id = a.warehouse_id left join distributors d on d.id = a.distributor_id
    where a.item_id = p_item_id and (p_warehouse_id is null or a.warehouse_id = p_warehouse_id)
      and a.created_at >= v_from and a.created_at < v_to
    union all
    select m.created_at, 'short', w.name, jsonb_build_object('kind', m.kind, 'note', m.note, 'by', m.by_name)
    from short_marks m join warehouses w on w.id = m.warehouse_id
    where m.item_id = p_item_id and (p_warehouse_id is null or m.warehouse_id = p_warehouse_id)
      and m.created_at >= v_from and m.created_at < v_to
    union all
    select b.created_at, 'blocked', w.name, jsonb_build_object('reason', b.reason, 'by', b.by_name)
    from item_blocks b join warehouses w on w.id = b.warehouse_id
    where b.item_id = p_item_id and (p_warehouse_id is null or b.warehouse_id = p_warehouse_id)
      and b.created_at >= v_from and b.created_at < v_to
    union all
    select x.created_at, 'discontinued', w.name, '{}'::jsonb
    from item_discontinued x join warehouses w on w.id = x.warehouse_id
    where x.item_id = p_item_id and (p_warehouse_id is null or x.warehouse_id = p_warehouse_id)
      and x.created_at >= v_from and x.created_at < v_to
  )
  select coalesce(jsonb_agg(jsonb_build_object('at', at, 'kind', kind, 'wh', wh) || d order by at desc), '[]'::jsonb)
    into v_ev from (select * from ev order by at desc limit 3000) z;

  return jsonb_build_object('item', v_item, 'summary', v_sum, 'events', v_ev);
end $$;

-- The bills of one day (no customer details)
create or replace function public.medicine_day_bills(p_item_id integer, p_warehouse_id integer, p_date date)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('bill', bill_no, 'time', sale_time, 'qty', qty, 'amount', amount) order by sale_time nulls last, bill_no), '[]'::jsonb)
  from sales_lines
  where public.is_staff() and item_id = p_item_id and warehouse_id = p_warehouse_id and sale_date = p_date
$$;

revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;
