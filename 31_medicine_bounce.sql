-- Update 34 (SQL 31): Medicine bounce
-- A customer asked for a medicine and the store did not have it.
--  * Admin or Manager uploads the bounce list (warehouse + date).
--  * Admin / Manager / Purchase Team give each line a Reason (fixed list; "Others" needs typed text)
--    and the Medicine type (Non Medicine / Acute / Chronic). Saved at once, with name and time.
--  * The medicine type is kept on the medicine (next list is pre-filled). Chronic also sets the
--    medicine's Chronic mark used by Min / Max; Acute / Non Medicine clears it.
--  * Reason "Short in market" also adds the medicine to the Short in market list.
-- Safe to re-run.
set client_min_messages = warning;

alter table public.items add column if not exists med_type text;   -- non_medicine | acute | chronic
update public.items set med_type = 'chronic' where med_type is null and chronic;

create table if not exists public.bounce_uploads (
  id           bigint generated always as identity primary key,
  warehouse_id integer not null references public.warehouses (id) on delete cascade,
  bounce_date  date not null,
  file_name    text,
  rows         integer not null default 0,
  by_user      uuid default auth.uid(),
  by_name      text,
  created_at   timestamptz not null default now()
);
create table if not exists public.bounce_lines (
  id           bigint generated always as identity primary key,
  upload_id    bigint not null references public.bounce_uploads (id) on delete cascade,
  warehouse_id integer not null references public.warehouses (id) on delete cascade,
  item_id      integer not null references public.items (id) on delete cascade,
  bounce_date  date not null,
  qty          numeric,
  customer     text,
  note         text,
  reason       text check (reason in ('first_enquiry', 'our_mistake', 'stock_out', 'slow', 'jit', 'available', 'others', 'short', 'monopoly')),
  reason_other text,
  med_type     text check (med_type in ('non_medicine', 'acute', 'chronic')),
  filled_by    uuid,
  filled_name  text,
  filled_at    timestamptz,
  created_at   timestamptz not null default now()
);
create index if not exists bounce_lines_date on public.bounce_lines (bounce_date, warehouse_id);
create index if not exists bounce_lines_item on public.bounce_lines (item_id);
create index if not exists bounce_lines_upload on public.bounce_lines (upload_id);
alter table public.bounce_uploads enable row level security;
alter table public.bounce_lines enable row level security;
drop policy if exists bounce_uploads_read on public.bounce_uploads;
create policy bounce_uploads_read on public.bounce_uploads for select to authenticated using (public.is_staff());
drop policy if exists bounce_lines_read on public.bounce_lines;
create policy bounce_lines_read on public.bounce_lines for select to authenticated using (public.is_staff());

-- p_rows: [{n: name, p: pack, q: qty, d: 'YYYY-MM-DD', c: customer, note}]
create or replace function public.import_bounces(p_warehouse_id integer, p_date date, p_file text, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_up bigint; v_new integer; v_lines integer;
begin
  if not public.has_role('admin', 'manager') then raise exception 'Only Admin or Manager can upload the bounce list'; end if;
  if p_date is null then raise exception 'Choose the bounce date'; end if;

  create temp table _b on commit drop as
  select trim(r ->> 'n') as n, coalesce(trim(r ->> 'p'), '') as p, nullif(r ->> 'q', '')::numeric as q,
         coalesce(nullif(r ->> 'd', '')::date, p_date) as d, nullif(trim(r ->> 'c'), '') as c, nullif(trim(r ->> 'note'), '') as note,
         ord
  from jsonb_array_elements(p_rows) with ordinality as x(r, ord)
  where nullif(trim(r ->> 'n'), '') is not null;
  if not exists (select 1 from _b) then raise exception 'No medicines found in the file'; end if;

  -- pack missing / "#N/A": use the medicine with that name if there is one
  update _b set p = (select i.pack_size from items i where public.norm_text(i.name) = public.norm_text(_b.n)
                     order by (select count(*) from sales_lines s where s.item_id = i.id) desc, i.id limit 1)
  where (p = '' or p ilike '#n/a') and exists (select 1 from items i where public.norm_text(i.name) = public.norm_text(_b.n));
  update _b set p = '' where p ilike '#n/a';

  with ins as (insert into items (name, pack_size)
               select distinct on (public.norm_text(n) || '|' || public.norm_text(p)) n, p from _b
               on conflict (norm_key) do nothing returning 1)
  select count(*) into v_new from ins;

  insert into bounce_uploads (warehouse_id, bounce_date, file_name, rows, by_name)
  values (p_warehouse_id, p_date, p_file, (select count(*) from _b),
          (select coalesce(nullif(full_name, ''), email) from profiles where user_id = auth.uid()))
  returning id into v_up;

  insert into bounce_lines (upload_id, warehouse_id, item_id, bounce_date, qty, customer, note)
  select v_up, p_warehouse_id, i.id, b.d, b.q, b.c, b.note
  from _b b join items i on i.norm_key = public.norm_text(b.n) || '|' || public.norm_text(b.p)
  order by b.ord;
  get diagnostics v_lines = row_count;
  return jsonb_build_object('upload_id', v_up, 'lines', v_lines, 'new_items', v_new);
end $$;

create or replace function public.delete_bounce_upload(p_upload_id bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.has_role('admin', 'manager') then raise exception 'Only Admin or Manager can delete a bounce list'; end if;
  delete from bounce_uploads where id = p_upload_id;
end $$;

-- bounces between two dates (all warehouses, or one), with the uploads of that period
create or replace function public.bounce_list(p_from date, p_to date, p_warehouse_id integer default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'Not allowed'; end if;
  return jsonb_build_object(
    'uploads', (select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'warehouse_id', u.warehouse_id, 'date', u.bounce_date,
                  'file', u.file_name, 'rows', u.rows, 'by', u.by_name, 'at', u.created_at,
                  'open', (select count(*) from bounce_lines l where l.upload_id = u.id and (l.reason is null or l.med_type is null)))
                  order by u.created_at desc), '[]'::jsonb)
                from bounce_uploads u where u.bounce_date between p_from and p_to
                  and (p_warehouse_id is null or u.warehouse_id = p_warehouse_id)),
    'lines', (select coalesce(jsonb_agg(jsonb_build_object(
                  'id', l.id, 'upload_id', l.upload_id, 'warehouse_id', l.warehouse_id, 'item_id', l.item_id,
                  'name', i.name, 'pack', i.pack_size, 'date', l.bounce_date, 'qty', l.qty, 'customer', l.customer, 'note', l.note,
                  'reason', l.reason, 'other', l.reason_other, 'type', l.med_type, 'item_type', i.med_type,
                  'by', l.filled_name, 'at', l.filled_at) order by l.bounce_date desc, l.upload_id desc, l.id), '[]'::jsonb)
              from bounce_lines l join items i on i.id = l.item_id
              where l.bounce_date between p_from and p_to and (p_warehouse_id is null or l.warehouse_id = p_warehouse_id)));
end $$;

-- save the reason and / or the type of one line (and the same medicine's other empty lines in the same list)
-- p_reason / p_type null = leave as it is; '' = clear
create or replace function public.set_bounce(p_line_id bigint, p_reason text, p_other text, p_type text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare l bounce_lines; v_name text; v_reason text; v_type text; v_same integer := 0;
begin
  if not public.has_role('admin', 'manager', 'purchase') then raise exception 'Not allowed'; end if;
  select * into l from bounce_lines where id = p_line_id;
  if not found then raise exception 'This bounce line was deleted — reload the page'; end if;
  v_reason := case when p_reason is null then l.reason else nullif(p_reason, '') end;
  v_type := case when p_type is null then l.med_type else nullif(p_type, '') end;
  if v_reason = 'others' and nullif(trim(coalesce(p_other, l.reason_other, '')), '') is null then
    raise exception 'Type the reason for "Others"';
  end if;
  v_name := (select coalesce(nullif(full_name, ''), email) from profiles where user_id = auth.uid());

  update bounce_lines set reason = v_reason,
         reason_other = case when v_reason = 'others' then nullif(trim(coalesce(p_other, reason_other)), '') end,
         med_type = v_type, filled_by = auth.uid(), filled_name = v_name, filled_at = now()
  where id = p_line_id;

  -- the same medicine again in this list, still empty: same answer
  if p_reason is not null and v_reason is not null then
    update bounce_lines set reason = v_reason, reason_other = case when v_reason = 'others' then nullif(trim(coalesce(p_other, l.reason_other)), '') end,
           filled_by = auth.uid(), filled_name = v_name, filled_at = now()
    where upload_id = l.upload_id and item_id = l.item_id and id <> l.id and reason is null;
    get diagnostics v_same = row_count;
  end if;

  if p_type is not null and v_type is not null then
    update bounce_lines set med_type = v_type where item_id = l.item_id and med_type is null;
    update items set med_type = v_type, chronic = (v_type = 'chronic') where id = l.item_id;
  end if;

  -- Short in market: put it on that list too (if not already marked short since the last order)
  if p_reason = 'short' and not exists (
       select 1 from short_marks s where s.warehouse_id = l.warehouse_id and s.item_id = l.item_id and s.kind = 'short'
         and s.created_at > coalesce((select max(o.placed_at) from orders o join order_lines ol on ol.order_id = o.id
                                      where o.warehouse_id = l.warehouse_id and ol.item_id = l.item_id), '-infinity')) then
    insert into short_marks (warehouse_id, item_id, kind, checked_pharmarack, checked_rs, note, by_name)
    values (l.warehouse_id, l.item_id, 'short', true, true, 'From the bounce list (' || to_char(l.bounce_date, 'DD Mon') || ')', v_name);
  end if;
  return jsonb_build_object('same', v_same);
end $$;

-- Medicine history: bounce lines in the ledger (same as SQL 27 plus the bounce part)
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
    union all
    -- customer bounce (store did not have it) — update 34
    select (bl.bounce_date::timestamp at time zone 'Asia/Kolkata') + interval '23 hours 58 minutes', 'cust_bounce', w.name,
           jsonb_build_object('qty', bl.qty, 'reason', bl.reason, 'other', bl.reason_other, 'type', bl.med_type, 'by', bl.filled_name, 'customer', bl.customer)
    from bounce_lines bl join warehouses w on w.id = bl.warehouse_id
    where bl.item_id = p_item_id and (p_warehouse_id is null or bl.warehouse_id = p_warehouse_id)
      and bl.bounce_date >= (v_from at time zone 'Asia/Kolkata')::date and bl.bounce_date < (v_to at time zone 'Asia/Kolkata')::date
  )
  select coalesce(jsonb_agg(jsonb_build_object('at', at, 'kind', kind, 'wh', wh) || d order by at desc), '[]'::jsonb)
    into v_ev from (select * from ev order by at desc limit 3000) z;

  return jsonb_build_object('item', v_item, 'summary', v_sum, 'events', v_ev);
end $$;

revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;

select 'Update 34 installed' as result;
