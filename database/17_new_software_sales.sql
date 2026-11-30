-- =====================================================================
-- Update 18 (30 Nov 2026): sales files from the NEW billing software
--  * SKU / item code saved and used to find the medicine next time
--  * strip conversion taken from pack wording ("strip of 10 tablets" = 10)
--  * each warehouse can store its name in the new software (Store column check)
--  (Item Amount, cancelled lines, name / pack clean-up are handled in the app)
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to re-run.
-- =====================================================================
set client_min_messages = warning;

alter table public.warehouses add column if not exists ext_name text;   -- e.g. "Rajnagar Extension"

create table if not exists public.item_skus (
  sku        text primary key,
  item_id    integer not null references public.items (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists item_skus_item on public.item_skus (item_id);
alter table public.item_skus enable row level security;
drop policy if exists item_skus_read on public.item_skus;
create policy item_skus_read on public.item_skus for select to authenticated using (public.is_staff());

-- Admin / Manager: remember the warehouse's name in the new software
create or replace function public.set_warehouse_ext_name(p_warehouse_id integer, p_name text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.has_role('admin', 'manager') then raise exception 'Not allowed'; end if;
  update warehouses set ext_name = nullif(trim(p_name), '') where id = p_warehouse_id;
end $$;

create or replace function public.import_sales_batch(p_upload_id bigint, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_wh integer; v_cut date;
  v_total integer; v_old integer; v_bad integer; v_lines integer; v_saved integer;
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
         coalesce(trim(r ->> 'p'), '')                                   as p,
         nullif(r ->> 'q', '')::numeric                                  as q,
         nullif(r ->> 'a', '')::numeric                                  as a,
         nullif(trim(r ->> 'k'), '')                                     as k,   -- SKU / item code (new software)
         nullif(r ->> 'l', '')::numeric                                  as l    -- loose units per strip, from the pack wording
  from jsonb_array_elements(p_rows) r;

  select count(*) into v_total from _rows;
  select count(*) into v_old from _rows where d is not null and d < v_cut;
  delete from _rows where d is not null and d < v_cut;
  select count(*) into v_bad from _rows where d is null or b is null or n is null or q is null or q <= 0;
  delete from _rows where d is null or b is null or n is null or q is null or q <= 0;

  -- a known SKU decides the medicine; otherwise name + pack (new medicines are added,
  -- with the strip conversion when the pack wording gives it, e.g. "strip of 10 tablets")
  alter table _rows add column item_id integer;
  update _rows r set item_id = s.item_id from item_skus s where r.k is not null and s.sku = r.k;
  insert into items (name, pack_size, loose_per_strip)
  select distinct on (public.norm_text(n) || '|' || public.norm_text(p)) n, p, l
  from _rows where item_id is null
  on conflict (norm_key) do nothing;
  update _rows r set item_id = i.id from items i
  where r.item_id is null and i.norm_key = public.norm_text(r.n) || '|' || public.norm_text(r.p);
  -- an existing medicine without a conversion gets it from the pack wording
  update items i set loose_per_strip = x.l
  from (select item_id, max(l) as l from _rows where l is not null group by item_id) x
  where i.id = x.item_id and i.loose_per_strip is null;
  -- remember each new SKU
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
                            'too_old', v_old, 'skipped', v_bad);
end $$;

revoke all on public.item_skus from anon;
revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;

select 'Update 18 installed' as result;
