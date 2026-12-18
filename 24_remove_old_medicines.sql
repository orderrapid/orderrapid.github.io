-- Update 25: fresh start on Rio names — remove every medicine that has no sales
-- (user decision 9 Dec 2026: all sales were re-uploaded with Rio names; the old eVital
--  medicines are saved outside the app). Run ONCE in the SQL Editor.
-- Removes, for each medicine without a single sale line in any warehouse:
--   purchases, purchase returns, stock lines, order lines (and orders left empty),
--   Min/Max levels, blocks, discontinued marks, short-in-market marks, Admin sheet lines,
--   SKU links, and the medicine itself. Distributor medicines mapped to it go back to "To map".

-- short-lived indexes so the deletes do not scan every table once per medicine
create index if not exists tmp_r_sales on public.sales_lines (item_id);
create index if not exists tmp_r_purch on public.purchase_lines (item_id);
create index if not exists tmp_r_ret on public.purchase_returns (item_id);
create index if not exists tmp_r_stock on public.stock_lines (item_id);
create index if not exists tmp_r_order on public.order_lines (item_id);
create index if not exists tmp_r_levels on public.item_levels (item_id);
create index if not exists tmp_r_admin on public.admin_order_lines (item_id);
create index if not exists tmp_r_short on public.short_marks (item_id);
create index if not exists tmp_r_skus on public.item_skus (item_id);
create index if not exists tmp_r_dsugg on public.dist_items (sugg_item_id);

do $$
declare v_items integer; v_orders integer; v_purch integer; v_dist integer;
begin
  create temp table _old on commit drop as
  select i.id from public.items i
  where not exists (select 1 from public.sales_lines s where s.item_id = i.id);
  alter table _old add primary key (id);
  select count(*) into v_items from _old;

  -- distributor medicines mapped to an old medicine go back to "To map"
  update public.dist_items d set item_id = null, status = 'new', mapped_by = null, mapped_at = null
  where d.item_id in (select id from _old);
  get diagnostics v_dist = row_count;
  update public.dist_items d set sugg_item_id = null, sugg_level = null where d.sugg_item_id in (select id from _old);
  update public.dist_items d set extra_item_ids = coalesce((select array_agg(e) from unnest(d.extra_item_ids) e where e not in (select id from _old)), '{}')
  where d.extra_item_ids && (select array_agg(id) from _old);
  update public.dist_map_file f set item_ids = coalesce((select array_agg(e) from unnest(f.item_ids) e where e not in (select id from _old)), '{}')
  where f.item_ids && (select array_agg(id) from _old);
  delete from public.dist_map_file where item_ids = '{}';

  delete from public.purchase_lines where item_id in (select id from _old);
  get diagnostics v_purch = row_count;
  delete from public.purchase_returns where item_id in (select id from _old);
  delete from public.stock_lines where item_id in (select id from _old);
  delete from public.order_lines where item_id in (select id from _old);
  delete from public.orders o where not exists (select 1 from public.order_lines l where l.order_id = o.id);
  get diagnostics v_orders = row_count;
  delete from public.item_levels where item_id in (select id from _old);
  delete from public.item_discontinued where item_id in (select id from _old);
  delete from public.item_blocks where item_id in (select id from _old);
  delete from public.short_marks where item_id in (select id from _old);
  delete from public.admin_order_lines where item_id in (select id from _old);
  delete from public.item_skus where item_id in (select id from _old);
  delete from public.items where id in (select id from _old);

  raise notice 'Removed % medicines with no sales (% purchase lines, % empty orders); % distributor medicines back to "To map"',
    v_items, v_purch, v_orders, v_dist;
end $$;

drop index if exists public.tmp_r_sales, public.tmp_r_purch, public.tmp_r_ret, public.tmp_r_stock, public.tmp_r_order,
  public.tmp_r_levels, public.tmp_r_admin, public.tmp_r_short, public.tmp_r_skus, public.tmp_r_dsugg;

-- what is left
select (select count(*) from public.items) as medicines_now,
       (select count(*) from public.items i where not exists (select 1 from public.sales_lines s where s.item_id = i.id)) as without_sales;
