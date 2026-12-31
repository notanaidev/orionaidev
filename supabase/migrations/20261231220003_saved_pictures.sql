-- Pictures Orion drew, saved once instead of being drawn again each time a chat is opened.
-- Public: anyone with a file's long random address can see it (shared chats need that), but only the owner can list files.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('pictures', 'pictures', true, 8388608, array['image/jpeg', 'image/png', 'image/webp']);

create policy "own pictures select" on storage.objects for select to authenticated
  using (bucket_id = 'pictures' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "own pictures delete" on storage.objects for delete to authenticated
  using (bucket_id = 'pictures' and (storage.foldername(name))[1] = (select auth.uid())::text);
-- A function, because a rule on storage.objects that reads storage.objects itself loops forever.
create function public.my_picture_count() returns bigint
language sql stable security definer set search_path = '' as $$
  select count(*) from storage.objects where bucket_id = 'pictures' and name like auth.uid()::text || '/%';
$$;
revoke execute on function public.my_picture_count() from public, anon;
grant execute on function public.my_picture_count() to authenticated;
-- shortcut: 500 pictures per person, raise it when someone gets there (later pictures still show, but are drawn again each time)
create policy "own pictures insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'pictures' and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select (auth.jwt()->>'is_anonymous')::boolean) is not true
    and public.my_picture_count() < 500);
