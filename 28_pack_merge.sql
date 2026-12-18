-- Update 29: one pack spelling per medicine
-- Rio writes packs as "strip of 10 tablets"; the Sales upload has always tidied that to "10 Tablet",
-- but Purchase / Stock / Admin order sheet uploads kept Rio's wording, so the same medicine was
-- saved twice (sales on one, purchases and orders on the other). From this update every upload
-- tidies the pack the same way. This file joins the pairs that already exist. Run ONCE.

-- Same rule as cleanPack() in js/excel.js
create or replace function public.clean_pack(p text)
returns text language plpgsql immutable as $$
declare m text[]; box text; u text; rest text; unit text;
begin
  m := regexp_match(coalesce(p, ''), '^\s*([A-Za-z]+?)s?\s+of\s+([0-9.]+)\s*([A-Za-z]+)?', 'i');
  if m is null then return trim(coalesce(p, '')); end if;
  box := lower(m[1]); u := lower(coalesce(m[3], ''));
  rest := lower(substr(trim(p), length(substring(trim(p) from '^\s*[A-Za-z]+\s+of\s+[0-9.]+\s*')) + 1));
  unit := case
    when rest ~ '\mtab(let)?s?\M' then 'Tablet'
    when rest ~ '\mcap(sule)?s?\M' then 'Capsule'
    when u in ('tablet', 'tablets', 'tab', 'tabs') then 'Tablet'
    when u in ('capsule', 'capsules', 'cap', 'caps') then 'Capsule'
    when u = 'ml' then 'Ml'
    when u in ('gm', 'g', 'gms', 'gram', 'grams') then 'Gm'
    when u = 'kg' then 'Kg'
    when u = 'mg' then 'Mg'
    when u in ('l', 'ltr', 'litre', 'liter') then 'Ltr'
    when u = '' then ''
    else upper(left(u, 1)) || regexp_replace(substr(u, 2), 's$', '') end;
  return m[2] || case when unit <> '' then ' ' || unit else '' end;
end $$;

-- short-lived indexes so deleting the joined copies is quick
create index if not exists tmp_p_sales on public.sales_lines (item_id);
create index if not exists tmp_p_purch on public.purchase_lines (item_id);
create index if not exists tmp_p_ret on public.purchase_returns (item_id);
create index if not exists tmp_p_stock on public.stock_lines (item_id);
create index if not exists tmp_p_order on public.order_lines (item_id);
create index if not exists tmp_p_levels on public.item_levels (item_id);
create index if not exists tmp_p_admin on public.admin_order_lines (item_id);
create index if not exists tmp_p_short on public.short_marks (item_id);
create index if not exists tmp_p_skus on public.item_skus (item_id);
create index if not exists tmp_p_dsugg on public.dist_items (sugg_item_id);

do $$
declare r jsonb; v_groups integer; v_renamed integer;
begin
  create temp table _g on commit drop as
  select i.id, public.norm_text(i.name) || '|' || public.norm_text(public.clean_pack(i.pack_size)) as k,
         i.pack_size = public.clean_pack(i.pack_size) as tidy,
         (select count(*) from sales_lines s where s.item_id = i.id) as sales
  from items i;
  -- the medicine kept in each group: the one with the most sales, then the tidy pack, then the oldest
  create temp table _keep on commit drop as
  select distinct on (k) k, id from _g order by k, sales desc, tidy desc, id;
  select count(*) into v_groups from (select k from _g group by k having count(*) > 1) x;

  create temp table _mg (from_id integer primary key, to_id integer not null) on commit drop;
  insert into _mg select g.id, k.id from _g g join _keep k on k.k = g.k where g.id <> k.id;

  r := public.merge_items_apply();

  -- the medicine kept gets the tidy pack (when another medicine does not already have that name + pack)
  update items i set pack_size = public.clean_pack(i.pack_size), updated_at = now()
  where i.pack_size <> public.clean_pack(i.pack_size)
    and not exists (select 1 from items z where z.id <> i.id
                    and z.norm_key = public.norm_text(i.name) || '|' || public.norm_text(public.clean_pack(i.pack_size)));
  get diagnostics v_renamed = row_count;
  raise notice 'Joined % medicines in % groups; % packs tidied', r ->> 'merged', v_groups, v_renamed;
end $$;

drop index if exists public.tmp_p_sales, public.tmp_p_purch, public.tmp_p_ret, public.tmp_p_stock, public.tmp_p_order,
  public.tmp_p_levels, public.tmp_p_admin, public.tmp_p_short, public.tmp_p_skus, public.tmp_p_dsugg;

-- arrivals: orders placed with the joined copies can now match their purchases
-- (this happens by itself the next time anyone opens Orders)

revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;

-- what is left: medicines whose name + pack still appear twice after tidying (should be 0)
select count(*) as still_double
from (select public.norm_text(name) || '|' || public.norm_text(public.clean_pack(pack_size)) as k from public.items group by 1 having count(*) > 1) x;
