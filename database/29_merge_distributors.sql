-- Update 32 (SQL 29): Merge distributors (Admin).
-- Two records for one distributor (e.g. "Retailer Shakti" orders vs "SASTASUNDAR HEALTHBUDDY LIMITED" bills,
-- or two spellings of Aadhikant) are joined into one. Everything moves to the kept record.
-- The merged record stays as a remembered alias (merged_into): any later file or screen that still uses
-- the old name is pointed to the kept record automatically.

alter table public.distributors add column if not exists merged_into integer references public.distributors (id);

-- the record a distributor id really means today (follows merges)
create or replace function public.dist_live(p_id integer)
returns integer language sql stable security definer set search_path = public as $$
  select coalesce((select d.merged_into from public.distributors d where d.id = p_id), p_id)
$$;

-- every insert / change on the tables that point at a distributor goes to the kept record
create or replace function public.trg_dist_live()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.distributor_id is not null then new.distributor_id := public.dist_live(new.distributor_id); end if;
  return new;
end $$;

create or replace function public.trg_dist_live_ol()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.other_dist_id is not null then new.other_dist_id := public.dist_live(new.other_dist_id); end if;
  if new.sugg_dist_id  is not null then new.sugg_dist_id  := public.dist_live(new.sugg_dist_id);  end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['orders','purchase_lines','purchase_returns','admin_order_lines','dist_list_uploads','dist_items','dist_map_file'] loop
    execute format('drop trigger if exists dist_live on public.%I', t);
    execute format('create trigger dist_live before insert or update of distributor_id on public.%I for each row execute function public.trg_dist_live()', t);
  end loop;
end $$;
drop trigger if exists dist_live on public.order_lines;
create trigger dist_live before insert or update of other_dist_id, sugg_dist_id on public.order_lines
  for each row execute function public.trg_dist_live_ol();

-- all distributors with how much each one is used (Admin card)
create or replace function public.distributor_usage()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.has_role('admin') then raise exception 'Only Admin can see this'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', d.id, 'name', d.name, 'active', d.active,
      'orders', coalesce(o.n, 0), 'last_order', o.last,
      'bills', coalesce(p.bills, 0), 'purchase_lines', coalesce(p.n, 0), 'last_bill', p.last,
      'returns', coalesce(r.n, 0), 'admin_lines', coalesce(a.n, 0), 'list_items', coalesce(li.n, 0),
      'aliases', (select jsonb_agg(m.name order by m.name) from distributors m where m.merged_into = d.id))
      order by d.name)
    from distributors d
    left join (select distributor_id, count(*) n, max(placed_at) last from orders group by 1) o on o.distributor_id = d.id
    left join (select distributor_id, count(*) n, count(distinct (warehouse_id, bill_no)) bills, max(purchase_date) last from purchase_lines group by 1) p on p.distributor_id = d.id
    left join (select distributor_id, count(*) n from purchase_returns group by 1) r on r.distributor_id = d.id
    left join (select distributor_id, count(*) n from admin_order_lines group by 1) a on a.distributor_id = d.id
    left join (select distributor_id, count(*) n from dist_items group by 1) li on li.distributor_id = d.id
    where d.merged_into is null), '[]'::jsonb);
end $$;

-- p_dry = true: only count what would move
create or replace function public.merge_distributors(p_keep integer, p_merge integer, p_dry boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  res jsonb;
  dup_pl integer; dup_pr integer; dup_li integer; dup_mf integer;
begin
  if not public.has_role('admin') then raise exception 'Only Admin can merge distributors'; end if;
  if p_keep is null or p_merge is null or p_keep = p_merge then raise exception 'Choose two different distributors'; end if;
  if not exists (select 1 from distributors where id = p_keep and merged_into is null) then raise exception 'The distributor to keep was not found'; end if;
  if not exists (select 1 from distributors where id = p_merge and merged_into is null) then raise exception 'The distributor to merge was not found (or is already merged)'; end if;

  select count(*) into dup_pl from purchase_lines a
   where a.distributor_id = p_merge and exists (select 1 from purchase_lines b where b.distributor_id = p_keep
     and b.warehouse_id = a.warehouse_id and b.bill_no = a.bill_no and b.item_id = a.item_id);
  select count(*) into dup_pr from purchase_returns a
   where a.distributor_id = p_merge and exists (select 1 from purchase_returns b where b.distributor_id = p_keep
     and b.warehouse_id = a.warehouse_id and b.return_date = a.return_date and b.ref_no = a.ref_no and b.item_id = a.item_id);
  select count(*) into dup_li from dist_items a
   where a.distributor_id = p_merge and exists (select 1 from dist_items b where b.distributor_id = p_keep and b.key = a.key);
  select count(*) into dup_mf from dist_map_file a
   where a.distributor_id = p_merge and exists (select 1 from dist_map_file b where b.distributor_id = p_keep and b.key = a.key);

  res := jsonb_build_object(
    'keep', (select name from distributors where id = p_keep),
    'merge', (select name from distributors where id = p_merge),
    'orders', (select count(*) from orders where distributor_id = p_merge),
    'order_lines', (select count(*) from order_lines where other_dist_id = p_merge or sugg_dist_id = p_merge),
    'purchase_lines', (select count(*) from purchase_lines where distributor_id = p_merge),
    'bills', (select count(distinct (warehouse_id, bill_no)) from purchase_lines where distributor_id = p_merge),
    'same_bill_twice', dup_pl,
    'returns', (select count(*) from purchase_returns where distributor_id = p_merge),
    'same_return_twice', dup_pr,
    'admin_lines', (select count(*) from admin_order_lines where distributor_id = p_merge),
    'lists', (select count(*) from dist_list_uploads where distributor_id = p_merge),
    'list_items', (select count(*) from dist_items where distributor_id = p_merge),
    'list_items_both', dup_li + dup_mf);
  if p_dry then return res; end if;

  -- same bill / return / list medicine under both names: keep the kept distributor's copy
  delete from purchase_lines a where a.distributor_id = p_merge and exists (select 1 from purchase_lines b where b.distributor_id = p_keep
     and b.warehouse_id = a.warehouse_id and b.bill_no = a.bill_no and b.item_id = a.item_id);
  delete from purchase_returns a where a.distributor_id = p_merge and exists (select 1 from purchase_returns b where b.distributor_id = p_keep
     and b.warehouse_id = a.warehouse_id and b.return_date = a.return_date and b.ref_no = a.ref_no and b.item_id = a.item_id);
  delete from dist_items a where a.distributor_id = p_merge and exists (select 1 from dist_items b where b.distributor_id = p_keep and b.key = a.key);
  delete from dist_map_file a where a.distributor_id = p_merge and exists (select 1 from dist_map_file b where b.distributor_id = p_keep and b.key = a.key);

  update orders            set distributor_id = p_keep where distributor_id = p_merge;
  update order_lines       set other_dist_id  = p_keep where other_dist_id  = p_merge;
  update order_lines       set sugg_dist_id   = p_keep where sugg_dist_id   = p_merge;
  update purchase_lines    set distributor_id = p_keep where distributor_id = p_merge;
  update purchase_returns  set distributor_id = p_keep where distributor_id = p_merge;
  update admin_order_lines set distributor_id = p_keep where distributor_id = p_merge;
  update dist_list_uploads set distributor_id = p_keep where distributor_id = p_merge;
  update dist_items        set distributor_id = p_keep where distributor_id = p_merge;
  update dist_map_file     set distributor_id = p_keep where distributor_id = p_merge;

  -- remember the old name (and any names merged into it earlier)
  update distributors set merged_into = p_keep where merged_into = p_merge;
  update distributors set merged_into = p_keep, active = false where id = p_merge;
  update distributors set active = true where id = p_keep;

  -- orders that now share the bill's distributor can be marked arrived
  perform public.match_arrivals(w.id) from warehouses w;
  return res;
end $$;

revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;
