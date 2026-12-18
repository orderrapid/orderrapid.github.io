-- Update 23: import ready-made mappings
--   * Rio ↔ eVital: links each Rio Catalog ID to our item (item_skus) and keeps the Rio name
--   * eVital ↔ distributor: maps a distributor's medicines to our items without the team
--     (applied to lists already uploaded, and to lists uploaded later)
-- Rules agreed 6 Dec: the team's own mapping (or "Not in our list") is never overwritten;
-- a pair whose pack numbers differ is only a suggestion to check; one distributor
-- medicine may stand for several of our items (duplicates).

alter table public.items add column if not exists rio_name text;
alter table public.items add column if not exists rio_pack text;
alter table public.items add column if not exists rio_sku  text;
alter table public.dist_items add column if not exists extra_item_ids integer[] not null default '{}';

-- ---------------------------------------------------------------- Rio ↔ eVital
-- p_rows: [{ s: Rio Catalog ID, rn: Rio name (cleaned), rp: Rio pack (cleaned), en: eVital name, ep: eVital pack }]
create or replace function public.import_rio_map(p_rows jsonb)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare v_rows integer; v_linked integer; v_named integer;
begin
  if not public.has_role('admin') then raise exception 'Only Admin can import the Rio mapping'; end if;
  create temp table if not exists _rm (s text, rn text, rp text, en text, ep text, item_id integer, how text) on commit drop;
  truncate _rm;
  insert into _rm (s, rn, rp, en, ep)
  select trim(x ->> 's'), nullif(trim(x ->> 'rn'), ''), nullif(trim(x ->> 'rp'), ''), trim(x ->> 'en'), coalesce(trim(x ->> 'ep'), '')
  from jsonb_array_elements(p_rows) x where coalesce(trim(x ->> 's'), '') <> '' and coalesce(trim(x ->> 'en'), '') <> '';
  get diagnostics v_rows = row_count;

  -- 1) exact eVital name + pack
  update _rm set item_id = i.id, how = 'exact'
  from items i where i.norm_key = public.norm_text(_rm.en) || '|' || public.norm_text(_rm.ep);
  -- 2) same eVital name, only one item with that name
  update _rm set item_id = u.id, how = 'name'
  from (select public.norm_text(name) as nk, min(id) as id from items group by 1 having count(*) = 1) u
  where _rm.item_id is null and u.nk = public.norm_text(_rm.en);

  -- one Rio ID → one of our items (if the file gives several, the one sold most recently)
  insert into item_skus (sku, item_id)
  select distinct on (s) s, r.item_id from _rm r
  left join (select sl.item_id, max(sl.sale_date) as ls from sales_lines sl
             where sl.sale_date >= current_date - 60 and sl.item_id in (select item_id from _rm where item_id is not null) group by 1) z on z.item_id = r.item_id
  where r.item_id is not null
  order by s, z.ls desc nulls last, r.item_id
  on conflict (sku) do update set item_id = excluded.item_id;
  get diagnostics v_linked = row_count;

  update items i set rio_name = r.rn, rio_pack = r.rp, rio_sku = r.s
  from (select distinct on (item_id) item_id, rn, rp, s from _rm where item_id is not null and rn is not null order by item_id, how, s) r
  where i.id = r.item_id and (i.rio_name is distinct from r.rn or i.rio_pack is distinct from r.rp or i.rio_sku is distinct from r.s);
  get diagnostics v_named = row_count;

  return jsonb_build_object('rows', v_rows, 'matched', (select count(*) from _rm where item_id is not null),
    'linked', v_linked, 'named', v_named,
    'missing', coalesce((select jsonb_agg(jsonb_build_array(s, rn, rp, en, ep)) from _rm where item_id is null), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------- eVital ↔ distributor
create table if not exists public.dist_map_file (
  distributor_id integer not null references public.distributors (id),
  key            text not null,            -- their name + pack, letters/numbers only, no separator
  name_key       text not null,            -- their name only (for rows without a pack)
  item_ids       integer[] not null,
  pack_ok        boolean not null,
  their_name     text,
  their_pack     text,
  created_at     timestamptz not null default now(),
  primary key (distributor_id, key)
);
alter table public.dist_map_file enable row level security;
drop policy if exists dist_map_file_read on public.dist_map_file;
create policy dist_map_file_read on public.dist_map_file for select to authenticated using (public.is_staff());

-- Apply the mapping file to a distributor's medicines that the team has not mapped yet
create or replace function public.apply_dist_map(p_distributor_id integer)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare v_mapped integer; v_check integer;
begin
  create temp table if not exists _am (id bigint, item_ids integer[], pack_ok boolean) on commit drop;
  truncate _am;
  insert into _am
  select distinct on (id) id, item_ids, pack_ok from (
    select d.id, f.item_ids, f.pack_ok, 1 as pri
    from (select id, public.norm_text(name) || public.norm_text(pack) as k from dist_items
          where distributor_id = p_distributor_id and status = 'new') d
    join dist_map_file f on f.distributor_id = p_distributor_id and f.key = d.k
    union all   -- file rows without a pack: match on the name alone
    select d.id, f.item_ids, f.pack_ok, 2
    from (select id, public.norm_text(name) as nk from dist_items
          where distributor_id = p_distributor_id and status = 'new') d
    join dist_map_file f on f.distributor_id = p_distributor_id and f.key = f.name_key and f.name_key = d.nk
  ) z order by id, pri;

  update dist_items d set status = 'mapped', item_id = a.item_ids[1], extra_item_ids = a.item_ids[2:],
         mapped_by = 'Mapping file', mapped_at = now(), sugg_item_id = null, sugg_level = null
  from _am a where a.id = d.id and a.pack_ok;
  get diagnostics v_mapped = row_count;

  update dist_items d set sugg_item_id = a.item_ids[1], sugg_level = 'likely'
  from _am a where a.id = d.id and not a.pack_ok;
  get diagnostics v_check = row_count;
  return jsonb_build_object('mapped', v_mapped, 'check', v_check);
end $$;

-- p_rows: [{ t: their name, tp: their pack (or empty when it is part of the name), en: eVital name, ep: eVital pack, eg: eVital name+pack written together }]
create or replace function public.import_dist_map(p_distributor_id integer, p_rows jsonb)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare v_rows integer; v_res jsonb;
begin
  if not public.has_role('admin') then raise exception 'Only Admin can import a mapping file'; end if;
  if not exists (select 1 from distributors where id = p_distributor_id) then raise exception 'Unknown distributor'; end if;

  create temp table if not exists _dm (t text, tp text, en text, ep text, eg text, item_id integer) on commit drop;
  truncate _dm;
  insert into _dm (t, tp, en, ep, eg)
  select trim(x ->> 't'), coalesce(trim(x ->> 'tp'), ''), nullif(trim(x ->> 'en'), ''), coalesce(trim(x ->> 'ep'), ''), nullif(trim(x ->> 'eg'), '')
  from jsonb_array_elements(p_rows) x where coalesce(trim(x ->> 't'), '') <> '';
  get diagnostics v_rows = row_count;

  update _dm set item_id = i.id from items i
  where _dm.en is not null and i.norm_key = public.norm_text(_dm.en) || '|' || public.norm_text(_dm.ep);
  -- name and pack written together ("Acnelak Soap75 Gm")
  if exists (select 1 from _dm where eg is not null) then
    update _dm set item_id = i.id
    from (select id, public.norm_text(name) || public.norm_text(pack_size) as g from items) i
    where _dm.item_id is null and _dm.eg is not null and i.g = public.norm_text(_dm.eg);
  end if;

  insert into dist_map_file (distributor_id, key, name_key, item_ids, pack_ok, their_name, their_pack)
  select p_distributor_id, k, min(nk),
         case when bool_or(pm) then array_agg(item_id order by item_id) filter (where pm) else array_agg(item_id order by item_id) end,
         bool_or(pm), min(t), min(tp)
  from (
    select distinct _dm.t, _dm.tp, _dm.item_id,
           public.norm_text(_dm.t) || public.norm_text(_dm.tp) as k, public.norm_text(_dm.t) as nk,
           -- same pack on both sides; when their pack is written inside the name ("ACITROM 1MG 30tab",
           -- "ACITROM 430'S") the last number of their name must end with our pack number
           case when _dm.tp <> '' then public.pack_nums(_dm.tp) = public.pack_nums(i.pack_size) and public.pack_nums(i.pack_size) <> ''
                else coalesce((regexp_match(_dm.t, '([0-9]+(?:\.[0-9]+)?)[^0-9]*$'))[1] like '%' || (regexp_match(i.pack_size, '([0-9]+(?:\.[0-9]+)?)'))[1], false) end as pm
    from _dm join items i on i.id = _dm.item_id
  ) z group by k
  on conflict (distributor_id, key) do update
    set item_ids = excluded.item_ids, pack_ok = excluded.pack_ok, name_key = excluded.name_key,
        their_name = excluded.their_name, their_pack = excluded.their_pack, created_at = now();

  v_res := public.apply_dist_map(p_distributor_id);
  return jsonb_build_object('rows', v_rows, 'found', (select count(*) from _dm where item_id is not null),
    'medicines', (select count(*) from dist_map_file where distributor_id = p_distributor_id),
    'sure', (select count(*) from dist_map_file where distributor_id = p_distributor_id and pack_ok),
    'mapped_now', v_res -> 'mapped', 'check_now', v_res -> 'check',
    'missing', coalesce((select jsonb_agg(jsonb_build_array(t, tp, coalesce(en, eg), ep)) from _dm where item_id is null), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------- updated from 20_distributor_lists.sql
create or replace function public.import_dist_list(p_distributor_id integer, p_list_date date, p_has_stock boolean,
                                                   p_file text, p_format text, p_rows jsonb)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare v_up bigint; v_new integer; v_rows integer; v_first boolean;
begin
  v_first := not exists (select 1 from dist_items where distributor_id = p_distributor_id);
  if v_first and not public.has_role('admin') then
    raise exception 'The first list of a distributor is imported by Admin. Please ask Admin to import it first.';
  end if;
  if not public.has_role('admin', 'manager', 'purchase') then raise exception 'Not allowed'; end if;
  if not exists (select 1 from distributors where id = p_distributor_id) then raise exception 'Unknown distributor'; end if;

  insert into dist_list_uploads (distributor_id, list_date, has_stock, file_name, file_format, by_name)
  values (p_distributor_id, p_list_date, p_has_stock, p_file, p_format,
          (select full_name from profiles where user_id = auth.uid()))
  returning id into v_up;

  create temp table if not exists _dl (n text, p text, c text, q numeric, r numeric, k text, key text) on commit drop;
  truncate _dl;
  insert into _dl
  select distinct on (key) n, p, c, q, r, k, key from (
    select trim(x ->> 'n') as n, coalesce(trim(x ->> 'p'), '') as p, nullif(trim(x ->> 'c'), '') as c,
           nullif(x ->> 'q', '')::numeric as q, nullif(x ->> 'r', '')::numeric as r, nullif(trim(x ->> 'k'), '') as k,
           public.norm_text(x ->> 'n') || '|' || public.norm_text(x ->> 'p') as key
    from jsonb_array_elements(p_rows) x where coalesce(trim(x ->> 'n'), '') <> '') a
  order by key, q desc nulls last;
  get diagnostics v_rows = row_count;

  select count(*) into v_new from _dl where not exists (select 1 from dist_items d where d.distributor_id = p_distributor_id and d.key = _dl.key);

  insert into dist_items (distributor_id, name, pack, company, code, key, last_upload_id, last_qty, last_rate, list_date)
  select p_distributor_id, n, p, c, k, key, v_up, case when p_has_stock then q end, r, p_list_date from _dl
  on conflict (distributor_id, key) do update
    set last_upload_id = excluded.last_upload_id, last_qty = excluded.last_qty, last_rate = coalesce(excluded.last_rate, dist_items.last_rate),
        list_date = excluded.list_date, company = coalesce(excluded.company, dist_items.company), code = coalesce(excluded.code, dist_items.code);

  update dist_list_uploads set rows = v_rows, new_items = v_new where id = v_up;
  perform public.apply_dist_map(p_distributor_id);   -- ready-made mapping file first
  perform public.dist_suggest(p_distributor_id);

  return (select jsonb_build_object('upload_id', v_up, 'rows', v_rows, 'new', v_new, 'first', v_first,
            'total', count(*), 'mapped', count(*) filter (where status = 'mapped'), 'skip', count(*) filter (where status = 'skip'),
            'to_map', count(*) filter (where status = 'new'),
            'strong', count(*) filter (where status = 'new' and sugg_level = 'strong'))
          from dist_items where distributor_id = p_distributor_id);
end $$;

create or replace function public.dist_suggest(p_distributor_id integer, p_ids bigint[] default null)
returns integer language plpgsql volatile security definer set search_path = public as $$
declare n integer;
begin
  create temp table if not exists _di (id bigint, kb text, kc text, pn text, fw text) on commit drop;
  truncate _di;
  insert into _di
  select d.id, public.name_base(d.name), public.name_core(d.name), public.pack_nums(d.pack),
         split_part(lower(regexp_replace(d.name, '[^a-zA-Z0-9 ]', ' ', 'g')), ' ', 1)
  from dist_items d
  where d.distributor_id = p_distributor_id and d.status = 'new' and (p_ids is null or d.id = any(p_ids));
  if not exists (select 1 from _di) then return 0; end if;

  create temp table if not exists _it (id integer, kb text, kc text, pn text, rank integer, fw text) on commit drop;
  truncate _it;
  -- only items whose name starts with the same word as some distributor medicine
  insert into _it
  select i.id, public.name_base(i.name), public.name_core(i.name), public.pack_nums(i.pack_size),
         (case when b.item_id is not null then 4 else 0 end) + (case when s.item_id is not null then 2 else 0 end)
         + (case when i.status = 'active' then 1 else 0 end),
         split_part(lower(regexp_replace(i.name, '[^a-zA-Z0-9 ]', ' ', 'g')), ' ', 1)
  from (select id, name, pack_size, status from items
        union all select id, rio_name, pack_size, status from items where rio_name is not null) i   -- eVital and Rio names
  left join (select distinct item_id from purchase_lines where distributor_id = p_distributor_id) b on b.item_id = i.id
  left join (select distinct item_id from sales_lines where sale_date >= current_date - 90) s on s.item_id = i.id
  where split_part(lower(regexp_replace(i.name, '[^a-zA-Z0-9 ]', ' ', 'g')), ' ', 1) in
        (select distinct split_part(lower(regexp_replace(d.name, '[^a-zA-Z0-9 ]', ' ', 'g')), ' ', 1) from dist_items d join _di on _di.id = d.id);

  with c as (
    select _di.id as did, _it.id as iid,
           case when _it.kb = _di.kb and (_it.pn = _di.pn or _di.pn = '') then 1
                when _it.kc = _di.kc and _di.kc not like '|%' and (_it.pn = _di.pn or _di.pn = '') then 2 end as lvl,
           _it.rank
    from _di join _it on (_it.kb = _di.kb or _it.kc = _di.kc)
    union all
    -- same brand, same numbers, same pack, and the item's name only adds words ("Gluformin G2 New Tablet")
    select _di.id, _it.id, 3, _it.rank
    from _di join _it on _it.fw = _di.fw and _it.pn = _di.pn and _di.pn <> ''
      and split_part(_it.kc, '|', 2) = split_part(_di.kc, '|', 2)
      and string_to_array(split_part(_di.kc, '|', 1), ' ') <@ string_to_array(split_part(_it.kc, '|', 1), ' ')
    union all
    -- the same medicine already mapped by the team for another distributor
    select _di.id, src.item_id, 0, 9
    from _di join dist_items src on src.status = 'mapped' and src.item_id is not null
      and public.name_base(src.name) = _di.kb and public.pack_nums(src.pack) = _di.pn and _di.pn <> ''
  ), best as (
    select distinct on (did) did, iid, lvl from c where lvl is not null
    order by did, lvl, rank desc, iid
  )
  update dist_items d set sugg_item_id = b.iid,
         sugg_level = case when b.lvl <= 1 and (select pn from _di where _di.id = d.id) <> '' then 'strong' else 'likely' end
  from best b where d.id = b.did;
  get diagnostics n = row_count;
  return n;
end $$;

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
              'item', case when f.item_id is not null then (select jsonb_build_object('id', i.id, 'name', coalesce(i.rio_name, i.name), 'evital', case when lower(i.rio_name) <> lower(i.name) then i.name end, 'pack', i.pack_size) from items i where i.id = f.item_id) end,
              'also', (select jsonb_agg(jsonb_build_object('id', i.id, 'name', coalesce(i.rio_name, i.name), 'pack', i.pack_size)) from items i where i.id = any(f.extra_item_ids)),
              'sugg', case when f.status = 'new' and f.sugg_item_id is not null then (select jsonb_build_object('id', i.id, 'name', coalesce(i.rio_name, i.name), 'evital', case when lower(i.rio_name) <> lower(i.name) then i.name end, 'pack', i.pack_size, 'level', f.sugg_level,
                'file', exists (select 1 from dist_map_file m where m.distributor_id = f.distributor_id and f.sugg_item_id = any(m.item_ids) and not m.pack_ok)) from items i where i.id = f.sugg_item_id) end) as r
     from f order by f.company nulls last, f.name offset greatest(p_offset, 0) limit least(greatest(p_limit, 1), 200)) t), '[]'::jsonb))
$$;

create or replace function public.search_items_map(p_distributor_id integer, p_q text)
returns jsonb language sql stable security definer set search_path = public as $$
  with w as (select array_agg(x) as ws from regexp_split_to_table(lower(trim(coalesce(p_q, ''))), '\s+') x where x <> ''),
  m as (
    select i.id, coalesce(i.rio_name, i.name) as name, case when lower(i.rio_name) <> lower(i.name) then i.name end as evital, i.pack_size, i.manufacturer, i.status
    from items i, w
    where public.is_staff() and w.ws is not null
      and (select bool_and(lower(i.name) like '%' || x || '%' or lower(coalesce(i.rio_name, '')) like '%' || x || '%' or lower(i.pack_size) like '%' || x || '%') from unnest(w.ws) x)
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

create or replace function public.dist_list_status()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(x order by x ->> 'name'), '[]'::jsonb) from (
    select jsonb_build_object('distributor_id', d.id, 'name', d.name,
             'total', (select count(*) from dist_items i where i.distributor_id = d.id),
             'mapped', (select count(*) from dist_items i where i.distributor_id = d.id and i.status = 'mapped'),
             'skip', (select count(*) from dist_items i where i.distributor_id = d.id and i.status = 'skip'),
             'to_map', (select count(*) from dist_items i where i.distributor_id = d.id and i.status = 'new'),
             'strong', (select count(*) from dist_items i where i.distributor_id = d.id and i.status = 'new' and i.sugg_level = 'strong'),
             'list_date', u.list_date, 'uploaded_at', u.created_at, 'by', u.by_name, 'has_stock', u.has_stock,
             'rows', u.rows, 'new', u.new_items, 'file', u.file_name,
             'file_map', (select count(*) from dist_map_file m where m.distributor_id = d.id),
             'in_stock', (select count(*) from dist_items i where i.distributor_id = d.id and i.last_upload_id = u.id and coalesce(i.last_qty, 1) > 0)) as x
    from distributors d
    left join lateral (select * from dist_list_uploads u where u.distributor_id = d.id order by created_at desc limit 1) u on true
    where (u.id is not null or exists (select 1 from dist_map_file m where m.distributor_id = d.id))
      and public.is_staff()) t
$$;

-- ---------------------------------------------------------------- Item master: Rio name, Rio ID, "No Rio ID" filter
create or replace function public.items_overview()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'Not allowed'; end if;
  return jsonb_build_object(
    'total',           (select count(*) from items),
    'no_conv',         (select count(*) from items_to_check),
    'no_category',     (select count(*) from items where category is null),
    'no_manufacturer', (select count(*) from items where manufacturer is null),
    'no_rio',          (select count(*) from items i where i.status = 'active' and not exists (select 1 from item_skus s where s.item_id = i.id)),
    'chronic',         (select count(*) from items where chronic),
    'discontinued',    (select count(*) from items i where i.status = 'discontinued'
                          or exists (select 1 from item_discontinued d where d.item_id = i.id)));
end $$;

create or replace function public.items_list(p_q text, p_filter text, p_offset integer, p_limit integer)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  if not public.is_staff() then raise exception 'Not allowed'; end if;
  with f as (
    select i.*, coalesce((select array_agg(d.warehouse_id order by d.warehouse_id) from item_discontinued d where d.item_id = i.id), '{}') as dw
    from items i
    where (coalesce(trim(p_q), '') = '' or i.name ilike '%' || trim(p_q) || '%' or i.rio_name ilike '%' || trim(p_q) || '%' or i.rio_sku ilike trim(p_q))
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
                       manufacturer, chronic, status, dw, updated_at, rio_name, rio_sku) order by name, pack_size) from pg), '[]'::jsonb))
  into v;
  return v;
end $$;

revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;
