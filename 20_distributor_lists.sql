-- Update 21: distributor lists + mapping their medicines to our item list
-- Admin imports a distributor's first list (in the distributor's own format);
-- the team maps each of their medicines to our item once; after that the
-- team uploads fresh lists and only new medicines need mapping.

create table if not exists public.dist_list_uploads (
  id             bigint generated always as identity primary key,
  distributor_id integer not null references public.distributors (id),
  list_date      date,
  has_stock      boolean not null default false,
  file_name      text,
  file_format    text,
  rows           integer not null default 0,
  new_items      integer not null default 0,
  by_name        text,
  created_by     uuid default auth.uid(),
  created_at     timestamptz not null default now()
);
create index if not exists dist_list_uploads_d on public.dist_list_uploads (distributor_id, created_at desc);

create table if not exists public.dist_items (
  id             bigint generated always as identity primary key,
  distributor_id integer not null references public.distributors (id),
  name           text not null,
  pack           text not null default '',
  company        text,
  code           text,
  key            text not null,                     -- their name + pack, letters/numbers only
  item_id        integer references public.items (id) on delete set null,
  status         text not null default 'new' check (status in ('new', 'mapped', 'skip')),
  sugg_item_id   integer references public.items (id) on delete set null,
  sugg_level     text,                              -- strong / likely
  mapped_by      text,
  mapped_at      timestamptz,
  last_upload_id bigint references public.dist_list_uploads (id) on delete set null,
  last_qty       numeric(12,2),
  last_rate      numeric(12,2),
  list_date      date,
  created_at     timestamptz not null default now(),
  unique (distributor_id, key)
);
create index if not exists dist_items_item on public.dist_items (item_id);

alter table public.dist_list_uploads enable row level security;
alter table public.dist_items enable row level security;
drop policy if exists dist_list_uploads_read on public.dist_list_uploads;
create policy dist_list_uploads_read on public.dist_list_uploads for select to authenticated using (public.is_staff());
drop policy if exists dist_items_read on public.dist_items;
create policy dist_items_read on public.dist_items for select to authenticated using (public.is_staff());

-- Name without the dosage form: "ACITROM 1MG" = "Acitrom 1mg Tablet"
create or replace function public.name_core(t text)
returns text language sql immutable parallel safe as $$
  select coalesce((select string_agg(distinct x, ' ' order by x) from (
           select m[1] as x from regexp_matches(lower(coalesce(t, '')), '[a-z]+', 'g') m) a
           where x not in ('mg', 'ml', 'mcg', 'gm', 'g', 'kg', 'ltr', 'iu', 'x', 'pcs', 'pc', 'piece', 'pieces',
                           'tab', 'tabs', 'tablet', 'tablets', 'cap', 'caps', 'capsule', 'capsules', 'syp', 'syr', 'syrup',
                           'susp', 'suspension', 'oint', 'ointment', 'drop', 'drops', 'cream', 'lotion', 'powder',
                           'sachet', 'softgel', 'softgels', 'inj', 'injection', 'sol', 'soln', 'solution', 's', 'oral')), '')
      || '|' ||
      coalesce((select string_agg(distinct m[1], ',' order by m[1]) from regexp_matches(coalesce(t, ''), '([0-9]+(?:\.[0-9]+)?)', 'g') m), '')
$$;

-- Pack numbers: "10TAB" = "10 Tablet" = "1*10"; "15S" = 15
create or replace function public.pack_nums(p text)
returns text language sql immutable parallel safe as $$
  select coalesce((select string_agg(distinct m[1], ',' order by m[1])
    from regexp_matches(regexp_replace(coalesce(p, ''), '^\s*1\s*[*xX]\s*', ''), '([0-9]+(?:\.[0-9]+)?)', 'g') m), '')
$$;

-- Suggest our item for every unmapped medicine of a distributor (or the given ids)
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
  from items i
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

-- Import a distributor list. p_rows: [{ n, p, c, q, r, k }]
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
  perform public.dist_suggest(p_distributor_id);

  return (select jsonb_build_object('upload_id', v_up, 'rows', v_rows, 'new', v_new, 'first', v_first,
            'total', count(*), 'mapped', count(*) filter (where status = 'mapped'), 'skip', count(*) filter (where status = 'skip'),
            'to_map', count(*) filter (where status = 'new'),
            'strong', count(*) filter (where status = 'new' and sugg_level = 'strong'))
          from dist_items where distributor_id = p_distributor_id);
end $$;

-- Status of every distributor that has a list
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
             'in_stock', (select count(*) from dist_items i where i.distributor_id = d.id and i.last_upload_id = u.id and coalesce(i.last_qty, 1) > 0)) as x
    from distributors d
    join lateral (select * from dist_list_uploads u where u.distributor_id = d.id order by created_at desc limit 1) u on true
    where public.is_staff()) t
$$;

-- One page of a distributor's medicines for the mapping screen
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
              'item', case when f.item_id is not null then (select jsonb_build_object('id', i.id, 'name', i.name, 'pack', i.pack_size) from items i where i.id = f.item_id) end,
              'sugg', case when f.status = 'new' and f.sugg_item_id is not null then (select jsonb_build_object('id', i.id, 'name', i.name, 'pack', i.pack_size, 'level', f.sugg_level) from items i where i.id = f.sugg_item_id) end) as r
     from f order by f.company nulls last, f.name offset greatest(p_offset, 0) limit least(greatest(p_limit, 1), 200)) t), '[]'::jsonb))
$$;

-- Search our item list for the mapping screen (all words must appear)
create or replace function public.search_items_map(p_distributor_id integer, p_q text)
returns jsonb language sql stable security definer set search_path = public as $$
  with w as (select array_agg(x) as ws from regexp_split_to_table(lower(trim(coalesce(p_q, ''))), '\s+') x where x <> ''),
  m as (
    select i.id, i.name, i.pack_size, i.manufacturer, i.status
    from items i, w
    where public.is_staff() and w.ws is not null
      and (select bool_and(lower(i.name) like '%' || x || '%' or lower(i.pack_size) like '%' || x || '%') from unnest(w.ws) x)
    limit 400
  ), c as (
    select m.*, b.item_id is not null as bought, s.last_sale
    from m
    left join (select distinct item_id from purchase_lines where distributor_id = p_distributor_id and item_id in (select id from m)) b on b.item_id = m.id
    left join (select item_id, max(sale_date) as last_sale from sales_lines
               where sale_date >= current_date - 180 and item_id in (select id from m) group by item_id) s on s.item_id = m.id
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'pack', pack_size, 'mfr', manufacturer, 'status', status,
           'bought', bought, 'last_sale', last_sale) order by bought desc, last_sale desc nulls last, status, name), '[]'::jsonb)
  from (select * from c order by bought desc, last_sale desc nulls last, status, name limit 30) t
$$;

-- Map one medicine (p_item_id), mark "not in our list" (p_skip) or undo (both empty)
create or replace function public.map_dist_item(p_id bigint, p_item_id integer, p_skip boolean default false)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  if not public.has_role('admin', 'manager', 'purchase') then raise exception 'Not allowed'; end if;
  update dist_items set
    item_id = case when p_skip then null else p_item_id end,
    status = case when p_skip then 'skip' when p_item_id is not null then 'mapped' else 'new' end,
    mapped_by = case when p_skip or p_item_id is not null then (select full_name from profiles where user_id = auth.uid()) end,
    mapped_at = case when p_skip or p_item_id is not null then now() end
  where id = p_id;
  if not found then raise exception 'Medicine not found'; end if;
  if not p_skip and p_item_id is null then
    perform public.dist_suggest((select distributor_id from dist_items where id = p_id), array[p_id]);
  end if;
end $$;

-- Accept the app's suggestions in one go (p_level 'strong' or 'all'); p_ids limits it to those rows
create or replace function public.accept_dist_suggestions(p_distributor_id integer, p_level text, p_ids bigint[] default null)
returns integer language plpgsql volatile security definer set search_path = public as $$
declare n integer;
begin
  if not public.has_role('admin', 'manager', 'purchase') then raise exception 'Not allowed'; end if;
  update dist_items set item_id = sugg_item_id, status = 'mapped',
         mapped_by = (select full_name from profiles where user_id = auth.uid()) || ' (suggestion)', mapped_at = now()
  where distributor_id = p_distributor_id and status = 'new' and sugg_item_id is not null
    and (p_level = 'all' or sugg_level = 'strong') and (p_ids is null or id = any(p_ids));
  get diagnostics n = row_count;
  return n;
end $$;

revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;
