-- Projects: a name, standing instructions and reference files that every chat inside it uses.
create table public.projects (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  instructions text not null default '' check (char_length(instructions) <= 4000),
  files jsonb not null default '[]'::jsonb check (jsonb_typeof(files) = 'array' and octet_length(files::text) <= 400000),
  updated_at timestamptz not null default now()
);
alter table public.projects enable row level security;
create policy "own projects select" on public.projects for select using (user_id = (select auth.uid()));
create policy "own projects insert" on public.projects for insert with check (user_id = (select auth.uid()));
create policy "own projects update" on public.projects for update using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own projects delete" on public.projects for delete using (user_id = (select auth.uid()));
create index projects_user_idx on public.projects (user_id);

-- Chats: pin to the top, and optionally belong to a project.
alter table public.chats add column pinned boolean not null default false;
alter table public.chats add column project_id text references public.projects(id) on delete set null;
create index chats_project_idx on public.chats (project_id);

-- Shared chats: a snapshot anyone with the link can read. No public select policy,
-- so nobody can list shares; the only way in is get_share(id) with the unguessable id.
create table public.shares (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  chat_id text not null references public.chats(id) on delete cascade,
  title text not null default '',
  messages jsonb not null check (jsonb_typeof(messages) = 'array' and octet_length(messages::text) <= 3000000),
  created_at timestamptz not null default now(),
  unique (chat_id)
);
alter table public.shares enable row level security;
create policy "own shares select" on public.shares for select using (user_id = (select auth.uid()));
create policy "own shares insert" on public.shares for insert with check (
  user_id = (select auth.uid())
  and exists (select 1 from public.chats c where c.id = chat_id and c.user_id = (select auth.uid()))
);
create policy "own shares update" on public.shares for update using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own shares delete" on public.shares for delete using (user_id = (select auth.uid()));
create index shares_user_idx on public.shares (user_id);

create function public.get_share(p_id uuid)
returns table (title text, messages jsonb, created_at timestamptz)
language sql stable security definer set search_path = public
as $$ select s.title, s.messages, s.created_at from public.shares s where s.id = p_id $$;
revoke execute on function public.get_share(uuid) from public;
grant execute on function public.get_share(uuid) to anon, authenticated;
