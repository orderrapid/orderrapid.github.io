-- Update 22: clean up distributor lists read with the wrong columns
-- (Marg "closing stock" Excel before this fix: pack read as "Pcs" from the Unit column,
--  stock not read, repeated page headings saved as medicines). Re-upload those lists after running this.
delete from public.dist_items d
using public.dist_list_uploads u
where u.id = d.last_upload_id and u.file_format = 'columns'
  and (lower(trim(d.pack)) in ('pcs', 'pc', 'unit', '') or lower(trim(d.name)) in ('description', 's.no.', 'sno'));

revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;
