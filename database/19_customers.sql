-- Update 20: unique customers + customer cohort (Admin only)
-- Customers are counted by mobile number (customers table). Bills with no
-- mobile number cannot be counted as customers and are shown separately.

-- 1. Customer figures for the Summary (selected warehouse + dates)
create or replace function public.customer_summary(p_warehouse_id integer, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r jsonb;
begin
  if not public.has_role('admin') then raise exception 'Not allowed'; end if;
  with cur as (
    select customer_id, sale_date, bill_no, amount
    from sales_lines where warehouse_id = p_warehouse_id and sale_date between p_from and p_to
  ), ids as (select distinct customer_id from cur where customer_id is not null),
  fst as (
    select s.customer_id, min(s.sale_date) as fd
    from sales_lines s join ids on ids.customer_id = s.customer_id
    where s.warehouse_id = p_warehouse_id group by 1
  )
  select jsonb_build_object(
    'customers', (select count(*) from ids),
    'new', (select count(*) from fst where fd >= p_from),
    'bills', (select count(distinct (sale_date, bill_no)) from cur),
    'bills_no_mobile', (select count(distinct (sale_date, bill_no)) from cur where customer_id is null),
    'bills_with_mobile', (select count(distinct (sale_date, bill_no)) from cur where customer_id is not null),
    'amount', (select coalesce(sum(amount), 0) from cur),
    'amount_with_mobile', (select coalesce(sum(amount), 0) from cur where customer_id is not null),
    'first_date', (select min(sale_date) from sales_lines where warehouse_id = p_warehouse_id)
  ) into r;
  return r;
end $$;

-- 2. Cohort: customers grouped by the month / week of their first bill at
--    this warehouse; for each later month / week, how many came back and
--    what they spent. p_chronic = only customers whose first bill had a
--    Chronic medicine.
create or replace function public.customer_cohort(p_warehouse_id integer, p_grain text, p_from date, p_chronic boolean default false)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare g text := case when p_grain = 'week' then 'week' else 'month' end; r jsonb;
begin
  if not public.has_role('admin') then raise exception 'Not allowed'; end if;
  with f as (
    select customer_id, min(sale_date) as fd
    from sales_lines where warehouse_id = p_warehouse_id and customer_id is not null group by 1
  ), ch as (
    select distinct s.customer_id
    from sales_lines s join f on f.customer_id = s.customer_id and s.sale_date = f.fd
    join items i on i.id = s.item_id
    where p_chronic and s.warehouse_id = p_warehouse_id and i.chronic
  ), fc as (
    select f.customer_id, date_trunc(g, f.fd)::date as c from f
    where f.fd >= coalesce(p_from, '1900-01-01'::date)
      and (not p_chronic or f.customer_id in (select customer_id from ch))
  ), act as (
    select fc.customer_id, fc.c, date_trunc(g, s.sale_date)::date as p, sum(coalesce(s.amount, 0)) as a
    from fc join sales_lines s on s.warehouse_id = p_warehouse_id and s.customer_id = fc.customer_id
    group by 1, 2, 3
  ), cells as (
    select c, case when g = 'week' then (p - c) / 7
                   else ((extract(year from p) - extract(year from c)) * 12 + extract(month from p) - extract(month from c))::int end as k,
           count(*) as n, round(sum(a)) as a
    from act group by 1, 2
  )
  select jsonb_build_object(
    'grain', g,
    'last', (select max(sale_date) from sales_lines where warehouse_id = p_warehouse_id),
    'first', (select min(sale_date) from sales_lines where warehouse_id = p_warehouse_id),
    'cells', coalesce((select jsonb_agg(jsonb_build_array(c, k, n, a) order by c, k) from cells), '[]'::jsonb)
  ) into r;
  return r;
end $$;

revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;
