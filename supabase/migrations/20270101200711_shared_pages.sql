-- Shared pages: a game or web page Orion wrote, as it was when shared. Like shares, nobody can list them; the only way in
-- is get_page(id) with the unguessable id. The app runs them in a sandboxed frame, away from its sign-in and storage.
create table public.pages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  chat_id text not null references public.chats(id) on delete cascade,
  html text not null check (octet_length(html) <= 1000000),
  hash text not null generated always as (md5(html)) stored,
  created_at timestamptz not null default now(),
  unique (chat_id, hash) -- sharing the same page again gives the same link
);
alter table public.pages enable row level security;
revoke all on public.pages from anon;
create policy "own pages select" on public.pages for select to authenticated using (user_id = (select auth.uid()));
create policy "own pages insert" on public.pages for insert to authenticated with check (
  user_id = (select auth.uid())
  and (select (auth.jwt()->>'is_anonymous')::boolean) is not true
  and exists (select 1 from public.chats c where c.id = chat_id and c.user_id = (select auth.uid()))
);
create policy "own pages update" on public.pages for update to authenticated using (user_id = (select auth.uid())) with check (
  user_id = (select auth.uid())
  and (select (auth.jwt()->>'is_anonymous')::boolean) is not true
  and exists (select 1 from public.chats c where c.id = chat_id and c.user_id = (select auth.uid()))
);
create policy "own pages delete" on public.pages for delete to authenticated using (user_id = (select auth.uid()));
create index pages_user_idx on public.pages (user_id);

create function public.get_page(p_id uuid) returns text
language sql stable security definer set search_path = ''
as $$ select p.html from public.pages p where p.id = p_id $$;
revoke execute on function public.get_page(uuid) from public;
grant execute on function public.get_page(uuid) to anon, authenticated;
