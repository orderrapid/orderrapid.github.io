-- Update 24: switch to Rio names + repair duplicates made by Rio-named uploads
-- Run once in the SQL Editor (it runs as the database owner; can take a minute).
--  1. Medicines that are the same Rio product are merged into one:
--     - a medicine created by a Rio-named upload (its name + pack = a Rio name + pack of ours)
--     - two eVital medicines that the Rio mapping links to the same Rio name + pack
--     - a medicine uploaded with pack "#N/A" whose name is exactly one Rio name of ours
--     Sales, stock, orders, purchases, returns, levels, tags and mappings move to the medicine kept.
--  2. Every medicine with a Rio name takes the Rio name and pack (the eVital name is kept in evital_name),
--     so Rio-named files match it directly from now on.
--  3. Sales upload: pack "#N/A" (or empty) is matched on the name alone.

alter table public.items add column if not exists evital_name text;
alter table public.items add column if not exists evital_pack text;

-- ---------------------------------------------------------------- merge helper
-- Moves everything from _mg.from_id to _mg.to_id, then deletes the from items.
create or replace function public.merge_items_apply()
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare v_from integer; v_sales integer;
begin
  select count(*) into v_from from _mg;
  if v_from = 0 then return jsonb_build_object('merged', 0); end if;
  create index if not exists _mg_from on _mg (from_id);
  analyze _mg;

  -- sales: same bill + same medicine after the merge are added up
  insert into sales_lines (warehouse_id, sale_date, bill_no, item_id, sale_time, customer_id, qty, amount)
  select s.warehouse_id, s.sale_date, s.bill_no, m.to_id, min(s.sale_time), max(s.customer_id), sum(s.qty), sum(s.amount)
  from sales_lines s join _mg m on m.from_id = s.item_id group by 1, 2, 3, 4
  on conflict (warehouse_id, sale_date, bill_no, item_id) do update
    set qty = sales_lines.qty + excluded.qty, amount = coalesce(sales_lines.amount, 0) + coalesce(excluded.amount, 0);
  get diagnostics v_sales = row_count;
  delete from sales_lines s using _mg m where s.item_id = m.from_id;

  insert into purchase_lines (warehouse_id, purchase_date, bill_no, distributor_id, item_id, qty, amount, upload_id, grn_at)
  select p.warehouse_id, p.purchase_date, p.bill_no, p.distributor_id, m.to_id, sum(p.qty), sum(p.amount), max(p.upload_id), min(p.grn_at)
  from purchase_lines p join _mg m on m.from_id = p.item_id group by 1, 2, 3, 4, 5
  on conflict (warehouse_id, distributor_id, bill_no, item_id) do update
    set qty = purchase_lines.qty + excluded.qty, amount = coalesce(purchase_lines.amount, 0) + coalesce(excluded.amount, 0);
  delete from purchase_lines p using _mg m where p.item_id = m.from_id;

  insert into purchase_returns (warehouse_id, return_date, ref_no, distributor_id, item_id, loose_qty, upload_id)
  select r.warehouse_id, r.return_date, r.ref_no, r.distributor_id, m.to_id, sum(r.loose_qty), max(r.upload_id)
  from purchase_returns r join _mg m on m.from_id = r.item_id group by 1, 2, 3, 4, 5
  on conflict (warehouse_id, return_date, ref_no, distributor_id, item_id) do update
    set loose_qty = purchase_returns.loose_qty + excluded.loose_qty;
  delete from purchase_returns r using _mg m where r.item_id = m.from_id;

  insert into stock_lines (upload_id, item_id, loose_qty)
  select s.upload_id, m.to_id, sum(s.loose_qty) from stock_lines s join _mg m on m.from_id = s.item_id group by 1, 2
  on conflict (upload_id, item_id) do update set loose_qty = stock_lines.loose_qty + excluded.loose_qty;
  delete from stock_lines s using _mg m where s.item_id = m.from_id;

  insert into order_lines (order_id, item_id, qty, suggested_qty, supplied_qty, bounced, arrived_qty, arrived_at, recv_at, other_dist_id, auto)
  select o.order_id, m.to_id, sum(o.qty), sum(o.suggested_qty), sum(o.supplied_qty), bool_or(o.bounced), sum(o.arrived_qty),
         min(o.arrived_at), max(o.recv_at), max(o.other_dist_id), bool_and(o.auto)
  from order_lines o join _mg m on m.from_id = o.item_id group by 1, 2
  on conflict (order_id, item_id) do update set qty = order_lines.qty + excluded.qty;
  delete from order_lines o using _mg m where o.item_id = m.from_id;

  -- one row per warehouse: keep the kept medicine's row, else take one from the merged ones
  update item_levels l set item_id = m.to_id from _mg m
  where l.item_id = m.from_id and l.ctid in (
    select distinct on (l2.warehouse_id, m2.to_id) l2.ctid from item_levels l2 join _mg m2 on m2.from_id = l2.item_id
    where not exists (select 1 from item_levels x where x.warehouse_id = l2.warehouse_id and x.item_id = m2.to_id)
    order by l2.warehouse_id, m2.to_id, l2.last_sold desc nulls last);
  delete from item_levels l using _mg m where l.item_id = m.from_id;

  insert into item_discontinued (item_id, warehouse_id, created_at, created_by)
  select distinct on (m.to_id, d.warehouse_id) m.to_id, d.warehouse_id, d.created_at, d.created_by
  from item_discontinued d join _mg m on m.from_id = d.item_id order by m.to_id, d.warehouse_id, d.created_at
  on conflict do nothing;
  delete from item_discontinued d using _mg m where d.item_id = m.from_id;

  insert into item_blocks (item_id, warehouse_id, reason, blocked_by, by_name, created_at)
  select distinct on (m.to_id, b.warehouse_id) m.to_id, b.warehouse_id, b.reason, b.blocked_by, b.by_name, b.created_at
  from item_blocks b join _mg m on m.from_id = b.item_id order by m.to_id, b.warehouse_id, b.created_at
  on conflict do nothing;
  delete from item_blocks b using _mg m where b.item_id = m.from_id;

  update short_marks x set item_id = m.to_id from _mg m where x.item_id = m.from_id;
  update admin_order_lines x set item_id = m.to_id from _mg m where x.item_id = m.from_id;
  update item_skus x set item_id = m.to_id from _mg m where x.item_id = m.from_id;
  update dist_items x set item_id = m.to_id from _mg m where x.item_id = m.from_id;
  update dist_items x set sugg_item_id = m.to_id from _mg m where x.sugg_item_id = m.from_id;
  update dist_items x set extra_item_ids = coalesce((select array_agg(distinct v) from (
      select coalesce(m.to_id, e) as v from unnest(x.extra_item_ids) e left join _mg m on m.from_id = e) z where v <> coalesce(x.item_id, -1)), '{}')
  where x.extra_item_ids && (select array_agg(from_id) from _mg);
  update dist_map_file x set item_ids = (select array_agg(distinct coalesce(m.to_id, e)) from unnest(x.item_ids) e left join _mg m on m.from_id = e)
  where x.item_ids && (select array_agg(from_id) from _mg);

  -- details the kept medicine is missing are taken from the merged ones
  update items i set
    category = coalesce(i.category, z.category), ailment = coalesce(i.ailment, z.ailment), brand = coalesce(i.brand, z.brand),
    manufacturer = coalesce(i.manufacturer, z.manufacturer), chronic = i.chronic or z.chronic,
    loose_per_strip = coalesce(i.loose_per_strip, z.lps)
  from (select m.to_id, max(f.category) as category, max(f.ailment) as ailment, max(f.brand) as brand, max(f.manufacturer) as manufacturer,
               bool_or(coalesce(f.chronic, false)) as chronic, max(f.loose_per_strip) as lps
        from _mg m join items f on f.id = m.from_id group by 1) z
  where i.id = z.to_id;

  delete from items i using _mg m where i.id = m.from_id;
  return jsonb_build_object('merged', v_from, 'sales_rows', v_sales);
end $$;

-- ---------------------------------------------------------------- 1. merge + 2. rename (one-time)
-- short-lived indexes so deleting merged medicines does not scan every table once per medicine
create index if not exists tmp_m_sales on public.sales_lines (item_id);
create index if not exists tmp_m_purch on public.purchase_lines (item_id);
create index if not exists tmp_m_ret on public.purchase_returns (item_id);
create index if not exists tmp_m_stock on public.stock_lines (item_id);
create index if not exists tmp_m_order on public.order_lines (item_id);
create index if not exists tmp_m_levels on public.item_levels (item_id);
create index if not exists tmp_m_admin on public.admin_order_lines (item_id);
create index if not exists tmp_m_short on public.short_marks (item_id);
create index if not exists tmp_m_skus on public.item_skus (item_id);
create index if not exists tmp_m_dsugg on public.dist_items (sugg_item_id);
do $$
declare r jsonb; v_renamed integer; v_skipped integer;
begin
  create temp table _rk on commit drop as
  select i.id, public.norm_text(i.rio_name) || '|' || public.norm_text(i.rio_pack) as k, public.norm_text(i.rio_name) as nk,
         exists (select 1 from item_skus s where s.item_id = i.id and s.sku = i.rio_sku) as linked
  from items i
  where i.rio_name is not null and i.rio_pack is not null and upper(i.rio_pack) not in ('#N/A', 'N/A', '');
  -- the medicine kept for each Rio name + pack
  create temp table _keep on commit drop as
  select distinct on (k) k, nk, id from _rk order by k, linked desc, id;
  create index on _keep (k); create index on _keep (nk);

  create temp table _mg (from_id integer primary key, to_id integer not null) on commit drop;
  -- a) two of our medicines linked to the same Rio product
  insert into _mg select r.id, k.id from _rk r join _keep k on k.k = r.k where r.id <> k.id on conflict do nothing;
  -- b) a medicine (without its own Rio link) whose name + pack is a Rio name + pack
  insert into _mg select i.id, k.id from items i join _keep k on k.k = i.norm_key
  where i.id <> k.id and i.rio_name is null on conflict do nothing;
  -- c) pack "#N/A" / empty: the name is exactly one Rio name
  insert into _mg select i.id, u.id from items i
  join (select nk, min(id) as id from _keep group by nk having count(*) = 1) u on u.nk = public.norm_text(i.name)
  where i.rio_name is null and upper(trim(i.pack_size)) in ('#N/A', 'N/A', '') and i.id <> u.id on conflict do nothing;

  r := public.merge_items_apply();
  raise notice 'Merged % medicines (% sales rows moved)', r ->> 'merged', r ->> 'sales_rows';

  -- rename: in two steps so two medicines swapping names never clash
  update items i set evital_name = coalesce(i.evital_name, i.name), evital_pack = coalesce(i.evital_pack, i.pack_size)
  from _keep k where i.id = k.id;
  create temp table _ren on commit drop as
  select k.id, i.rio_name, i.rio_pack from _keep k join items i on i.id = k.id
  where i.norm_key <> k.k
    and not exists (select 1 from items z where z.norm_key = k.k and z.id not in (select id from _keep));
  update items i set name = i.name || ' ~' || i.id from _ren r where i.id = r.id;
  update items i set name = r.rio_name, pack_size = r.rio_pack, updated_at = now() from _ren r where i.id = r.id;
  get diagnostics v_renamed = row_count;
  select count(*) into v_skipped from _keep k join items i on i.id = k.id where i.norm_key <> k.k;
  raise notice 'Renamed % medicines to their Rio name (% could not be renamed)', v_renamed, v_skipped;
end $$;

drop index if exists public.tmp_m_sales, public.tmp_m_purch, public.tmp_m_ret, public.tmp_m_stock, public.tmp_m_order,
  public.tmp_m_levels, public.tmp_m_admin, public.tmp_m_short, public.tmp_m_skus, public.tmp_m_dsugg;

-- ---------------------------------------------------------------- 3. sales upload: "#N/A" pack → match on name
create or replace function public.import_sales_batch(p_upload_id bigint, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_wh integer; v_cut date;
  v_total integer; v_old integer; v_bad integer; v_lines integer; v_saved integer; v_new integer;
begin
  if not public.has_role('admin', 'manager') then
    raise exception 'Only Admin or Manager can upload sales';
  end if;
  select warehouse_id into v_wh from sales_uploads where id = p_upload_id and status = 'running';
  if v_wh is null then raise exception 'Upload % is not open', p_upload_id; end if;

  v_cut := current_date - coalesce((select value::int from settings where key = 'sales_keep_days'), 400);

  create temp table _rows on commit drop as
  select nullif(r ->> 'd', '')::date                                     as d,
         nullif(r ->> 't', '')::time                                     as t,
         nullif(trim(r ->> 'b'), '')                                     as b,
         nullif(regexp_replace(coalesce(r ->> 'm', ''), '\D', '', 'g'), '') as m,
         nullif(trim(r ->> 'n'), '')                                     as n,
         case when upper(trim(coalesce(r ->> 'p', ''))) in ('#N/A', 'N/A', 'NA', '-', '0') then '' else coalesce(trim(r ->> 'p'), '') end as p,
         nullif(r ->> 'q', '')::numeric                                  as q,
         nullif(r ->> 'a', '')::numeric                                  as a,
         nullif(trim(r ->> 'k'), '')                                     as k,
         nullif(r ->> 'l', '')::numeric                                  as l
  from jsonb_array_elements(p_rows) r;

  select count(*) into v_total from _rows;
  select count(*) into v_old from _rows where d is not null and d < v_cut;
  delete from _rows where d is not null and d < v_cut;
  select count(*) into v_bad from _rows where d is null or b is null or n is null or q is null or q <= 0;
  delete from _rows where d is null or b is null or n is null or q is null or q <= 0;

  -- 1) a known SKU, 2) name + pack, 3) no pack: the only medicine with that name; else a new medicine
  alter table _rows add column item_id integer;
  update _rows r set item_id = s.item_id from item_skus s where r.k is not null and s.sku = r.k;
  update _rows r set item_id = i.id from items i
  where r.item_id is null and i.norm_key = public.norm_text(r.n) || '|' || public.norm_text(r.p);
  if exists (select 1 from _rows where item_id is null and p = '') then
    update _rows r set item_id = u.id
    from (select public.norm_text(name) as nk, min(id) as id from items where status = 'active' group by 1 having count(*) = 1) u
    where r.item_id is null and r.p = '' and u.nk = public.norm_text(r.n);
  end if;
  insert into items (name, pack_size, loose_per_strip)
  select distinct on (public.norm_text(n) || '|' || public.norm_text(p)) n, p, l
  from _rows where item_id is null
  on conflict (norm_key) do nothing;
  get diagnostics v_new = row_count;
  update _rows r set item_id = i.id from items i
  where r.item_id is null and i.norm_key = public.norm_text(r.n) || '|' || public.norm_text(r.p);
  update items i set loose_per_strip = x.l
  from (select item_id, max(l) as l from _rows where l is not null group by item_id) x
  where i.id = x.item_id and i.loose_per_strip is null;
  insert into item_skus (sku, item_id)
  select distinct on (k) k, item_id from _rows where k is not null and item_id is not null
  on conflict (sku) do nothing;

  insert into customers (mobile)
  select distinct m from _rows where m is not null
  on conflict (mobile) do nothing;

  -- the same medicine twice on one bill (e.g. two spellings) is added up
  with grouped as (
    select r.d, r.b, r.item_id, min(r.t) as t, max(c.id) as customer_id, sum(r.q) as q, sum(r.a) as a
    from _rows r
    left join customers c on c.mobile = r.m
    where r.item_id is not null
    group by r.d, r.b, r.item_id
  ), ins as (
    insert into sales_lines (warehouse_id, sale_date, bill_no, item_id, sale_time, customer_id, qty, amount)
    select v_wh, d, b, item_id, t, customer_id, q, a from grouped
    on conflict do nothing
    returning 1
  )
  select (select count(*) from grouped), (select count(*) from ins) into v_lines, v_saved;

  update sales_uploads set
    rows_in_file = rows_in_file + v_total,
    rows_saved   = rows_saved + v_saved,
    rows_already = rows_already + (v_lines - v_saved),
    rows_too_old = rows_too_old + v_old,
    rows_skipped = rows_skipped + v_bad,
    first_date   = least(first_date, (select min(d) from _rows)),
    last_date    = greatest(last_date, (select max(d) from _rows))
  where id = p_upload_id;

  return jsonb_build_object('rows', v_total, 'saved', v_saved, 'already', v_lines - v_saved,
                            'too_old', v_old, 'skipped', v_bad, 'new_items', v_new);
end $$;

-- ---------------------------------------------------------------- show the old eVital name under the Rio name
create or replace function public.dist_items_page(p_distributor_id integer, p_filter text, p_q text default null,
                                                  p_offset integer default 0, p_limit integer default 50)
returns jsonb language sql stable security definer set search_path = public as $$
  with f as (
    select d.* from dist_items d
    where d.distributor_id = p_distributor_id and public.is_staff()
      and case p_filter when 'tomap' then d.status = 'new'
                        when 'strong' then d.status = 'new' and d.sugg_level = 'strong'
                        when 'likely' then d.status = 'new' and d.sugg_level = 'likely'
                        when 'nosugg' then d.status = 'new' and d.sugg_item_id is null
                        when 'mapped' then d.status = 'mapped'
                        when 'skip' then d.status = 'skip'
                        else true end
      and (coalesce(p_q, '') = '' or d.name ilike '%' || p_q || '%' or d.company ilike '%' || p_q || '%')
  )
  select jsonb_build_object('total', (select count(*) from f), 'latest',
           (select max(id) from dist_list_uploads where distributor_id = p_distributor_id),
           'rows', coalesce((select jsonb_agg(r order by r ->> 'company', r ->> 'name') from (
     select jsonb_build_object('id', f.id, 'name', f.name, 'pack', f.pack, 'company', f.company, 'code', f.code,
              'qty', f.last_qty, 'rate', f.last_rate, 'status', f.status, 'upload', f.last_upload_id,
              'by', f.mapped_by, 'at', f.mapped_at,
              'item', case when f.item_id is not null then (select jsonb_build_object('id', i.id, 'name', coalesce(i.rio_name, i.name), 'evital', case when lower(i.evital_name) <> lower(i.name) then i.evital_name end, 'pack', i.pack_size) from items i where i.id = f.item_id) end,
              'also', (select jsonb_agg(jsonb_build_object('id', i.id, 'name', coalesce(i.rio_name, i.name), 'pack', i.pack_size)) from items i where i.id = any(f.extra_item_ids)),
              'sugg', case when f.status = 'new' and f.sugg_item_id is not null then (select jsonb_build_object('id', i.id, 'name', coalesce(i.rio_name, i.name), 'evital', case when lower(i.evital_name) <> lower(i.name) then i.evital_name end, 'pack', i.pack_size, 'level', f.sugg_level,
                'file', exists (select 1 from dist_map_file m where m.distributor_id = f.distributor_id and f.sugg_item_id = any(m.item_ids) and not m.pack_ok)) from items i where i.id = f.sugg_item_id) end) as r
     from f order by f.company nulls last, f.name offset greatest(p_offset, 0) limit least(greatest(p_limit, 1), 200)) t), '[]'::jsonb))
$$;

create or replace function public.search_items_map(p_distributor_id integer, p_q text)
returns jsonb language sql stable security definer set search_path = public as $$
  with w as (select array_agg(x) as ws from regexp_split_to_table(lower(trim(coalesce(p_q, ''))), '\s+') x where x <> ''),
  m as (
    select i.id, coalesce(i.rio_name, i.name) as name, case when lower(i.evital_name) <> lower(i.name) then i.evital_name end as evital, i.pack_size, i.manufacturer, i.status
    from items i, w
    where public.is_staff() and w.ws is not null
      and (select bool_and(lower(i.name) like '%' || x || '%' or lower(coalesce(i.rio_name, '')) like '%' || x || '%' or lower(coalesce(i.evital_name, '')) like '%' || x || '%' or lower(i.pack_size) like '%' || x || '%') from unnest(w.ws) x)
    limit 400
  ), c as (
    select m.*, b.item_id is not null as bought, s.last_sale
    from m
    left join (select distinct item_id from purchase_lines where distributor_id = p_distributor_id and item_id in (select id from m)) b on b.item_id = m.id
    left join (select item_id, max(sale_date) as last_sale from sales_lines
               where sale_date >= current_date - 180 and item_id in (select id from m) group by item_id) s on s.item_id = m.id
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'evital', evital, 'pack', pack_size, 'mfr', manufacturer, 'status', status,
           'bought', bought, 'last_sale', last_sale) order by bought desc, last_sale desc nulls last, status, name), '[]'::jsonb)
  from (select * from c order by bought desc, last_sale desc nulls last, status, name limit 30) t
$$;

create or replace function public.items_list(p_q text, p_filter text, p_offset integer, p_limit integer)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  if not public.is_staff() then raise exception 'Not allowed'; end if;
  with f as (
    select i.*, coalesce((select array_agg(d.warehouse_id order by d.warehouse_id) from item_discontinued d where d.item_id = i.id), '{}') as dw
    from items i
    where (coalesce(trim(p_q), '') = '' or i.name ilike '%' || trim(p_q) || '%' or i.rio_name ilike '%' || trim(p_q) || '%' or i.evital_name ilike '%' || trim(p_q) || '%' or i.rio_sku ilike trim(p_q))
      and case coalesce(p_filter, 'all')
            when 'no_conv' then public.conversion_problem(i.pack_size, i.loose_per_strip) is not null and i.status = 'active'
            when 'no_category' then i.category is null
            when 'no_manufacturer' then i.manufacturer is null
            when 'no_rio' then i.status = 'active' and not exists (select 1 from item_skus s where s.item_id = i.id)
            when 'chronic' then i.chronic
            when 'discontinued' then i.status = 'discontinued' or exists (select 1 from item_discontinued d where d.item_id = i.id)
            else true end
  ), pg as (
    select * from f order by name, pack_size offset greatest(p_offset, 0) limit least(greatest(p_limit, 1), 5000)
  )
  select jsonb_build_object('total', (select count(*) from f),
    'rows', coalesce((select jsonb_agg(jsonb_build_array(id, name, pack_size, loose_per_strip, category, ailment, brand,
                       manufacturer, chronic, status, dw, updated_at, rio_name, rio_sku, evital_name) order by name, pack_size) from pg), '[]'::jsonb))
  into v;
  return v;
end $$;

revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;
