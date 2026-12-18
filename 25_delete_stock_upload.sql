-- Update 26: Admin can see and delete stock uploads (Stock page)

create or replace function public.stock_upload_list(p_warehouse_id integer)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'file', u.file_name, 'at', u.created_at,
           'rows', (select count(*) from stock_lines l where l.upload_id = u.id),
           'by', (select full_name from profiles p where p.user_id = u.uploaded_by)) order by u.created_at desc), '[]'::jsonb)
  from stock_uploads u
  where u.warehouse_id = p_warehouse_id and public.has_role('admin')
$$;

create or replace function public.delete_stock_upload(p_id bigint)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  if not public.has_role('admin') then raise exception 'Only Admin can delete a stock upload'; end if;
  delete from stock_uploads where id = p_id;   -- its lines go with it
  if not found then raise exception 'Stock upload not found'; end if;
end $$;

revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;
