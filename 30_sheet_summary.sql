-- Update 33 (SQL 30):
--  1) Sheet summary: what happened to each line of Admin's order sheet (ordered / pending / removed,
--     to which distributor, by whom, how, arrived / bounced).
--  2) Double-order check: Place order stops if someone else ordered the same medicine for the
--     warehouse after this person's Order Sheet was loaded, and asks what to do.

-- the database's clock (the Order Sheet remembers when it was loaded)
create or replace function public.server_now()
returns timestamptz language sql stable as $$ select now() $$;

-- ---------------- 1) sheet summary ----------------
create index if not exists admin_order_lines_created on public.admin_order_lines (created_at);
create index if not exists orders_wh_placed on public.orders (warehouse_id, placed_at);

-- p_day: the day the sheets were uploaded (India time); null = the latest day with an upload
create or replace function public.admin_sheet_summary(p_day date default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_day date; v_from timestamptz; v_to timestamptz;
begin
  if not public.is_staff() then raise exception 'Not allowed'; end if;
  v_day := coalesce(p_day, (select max((created_at at time zone 'Asia/Kolkata')::date) from admin_order_uploads));
  if v_day is null then return jsonb_build_object('day', null, 'days', '[]'::jsonb, 'uploads', '[]'::jsonb, 'lines', '[]'::jsonb); end if;
  v_from := v_day::timestamp at time zone 'Asia/Kolkata';
  v_to := v_from + interval '1 day';
  return jsonb_build_object(
    'day', v_day,
    'days', (select coalesce(jsonb_agg(d order by d desc), '[]'::jsonb) from (
               select distinct (created_at at time zone 'Asia/Kolkata')::date d from admin_order_uploads
               order by 1 desc limit 60) x),
    'uploads', (select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'warehouse_id', u.warehouse_id, 'file', u.file_name,
                  'rows', u.rows, 'by', u.by_name, 'at', u.created_at) order by u.created_at), '[]'::jsonb)
                from admin_order_uploads u where u.created_at >= v_from and u.created_at < v_to),
    'lines', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', l.id, 'upload_id', l.upload_id, 'warehouse_id', l.warehouse_id, 'item_id', l.item_id,
        'name', i.name, 'pack', i.pack_size, 'qty', l.qty, 'dist', l.distributor_id, 'tag', l.tag, 'note', l.note,
        'done_at', l.done_at, 'removed_at', l.removed_at,
        'replaced', (l.removed_at is not null and exists (select 1 from admin_order_lines l2 where l2.warehouse_id = l.warehouse_id
                       and l2.item_id = l.item_id and l2.id <> l.id and l2.created_at = l.removed_at)),
        'done_by', (select coalesce(nullif(p.full_name, ''), p.email) from profiles p where p.user_id = l.done_by),
        'order_id', o.order_id, 'order_no', o.order_no, 'o_dist', o.distributor_id, 'o_qty', o.qty, 'method', o.method,
        'placed_at', o.placed_at, 'cancelled', o.cancelled_at is not null,
        'arrived', o.arrived_qty, 'supplied', o.supplied_qty, 'bounced', o.bounced, 'recv_at', o.recv_at, 'other_dist', o.other_dist_id)
        order by l.id), '[]'::jsonb)
      from admin_order_lines l
      join items i on i.id = l.item_id
      left join lateral (
        select ord.id as order_id, ord.order_no, ord.distributor_id, ord.method, ord.placed_at, ord.cancelled_at,
               ol.qty, ol.arrived_qty, ol.supplied_qty, ol.bounced, ol.recv_at, ol.other_dist_id
        from orders ord join order_lines ol on ol.order_id = ord.id and ol.item_id = l.item_id
        where l.done_at is not null and ord.warehouse_id = l.warehouse_id
          and ord.placed_at between l.done_at - interval '5 seconds' and l.done_at + interval '5 seconds'
        order by abs(extract(epoch from ord.placed_at - l.done_at)) limit 1) o on true
      where l.created_at >= v_from and l.created_at < v_to));
end $$;

-- ---------------- 2) double-order check ----------------
-- p_since: when this person's Order Sheet was loaded. p_force: order again anyway.
drop function if exists public.place_orders(integer, text, jsonb, jsonb, jsonb);
create or replace function public.place_orders(p_warehouse_id integer, p_note text, p_lines jsonb, p_expected jsonb default null,
                                               p_methods jsonb default null, p_since timestamptz default null, p_force boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_d integer; v_id bigint; v_no text; v_out jsonb := '[]'::jsonb; v_blocked text; v_already jsonb;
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
  if exists (select distinct (l ->> 'distributor_id') as d from jsonb_array_elements(p_lines) l
             where coalesce(p_methods -> (l ->> 'distributor_id') ->> 'm', '') not in ('call', 'pharmarack', 'excel', 'software', 'other')) then
    raise exception 'Choose how each order was placed (Call / Pharmarack / Excel sheet shared / Distributor software / Other). If you do not see this choice, press Ctrl + Shift + R.';
  end if;

  -- ordered by someone after this Order Sheet was loaded: nothing is placed, the screen asks first
  if p_since is not null and not coalesce(p_force, false) then
    select jsonb_agg(jsonb_build_object('item_id', x.item_id, 'name', x.name, 'pack', x.pack_size, 'qty', x.qty,
             'order_no', x.order_no, 'distributor', x.dist, 'by', x.who, 'at', x.placed_at) order by x.name, x.placed_at)
    into v_already
    from (select ol.item_id, i.name, i.pack_size, ol.qty, o.order_no, d.name as dist, o.placed_at,
                 (select coalesce(nullif(p.full_name, ''), p.email) from profiles p where p.user_id = o.placed_by) as who
          from orders o join order_lines ol on ol.order_id = o.id
          join items i on i.id = ol.item_id left join distributors d on d.id = o.distributor_id
          where o.warehouse_id = p_warehouse_id and o.cancelled_at is null and o.placed_at > p_since
            and ol.item_id in (select (l ->> 'item_id')::integer from jsonb_array_elements(p_lines) l where (l ->> 'qty')::numeric > 0)) x;
    if v_already is not null then return jsonb_build_object('already', v_already); end if;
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

revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;

select 'Update 33 installed' as result;
