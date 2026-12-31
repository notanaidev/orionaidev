create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  username text not null,
  created_at timestamptz not null default now()
);
create unique index profiles_username_lower on public.profiles (lower(username));
alter table public.profiles enable row level security;
create policy "read own profile" on public.profiles for select using (id = auth.uid());

-- Email sign-up sends a username; Google and guests may not, so fall back.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  wanted text := nullif(trim(new.raw_user_meta_data->>'username'), '');
begin
  if wanted is null then
    wanted := left(regexp_replace(lower(coalesce(split_part(new.email, '@', 1), 'user')), '[^a-z0-9_.-]', '', 'g'), 20)
              || '_' || substr(md5(random()::text), 1, 5);
  end if;
  -- A taken username raises here on purpose: the app shows "That username is already taken."
  insert into public.profiles (id, username) values (new.id, wanted);
  return new;
end $$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.name_available(n text)
returns boolean language sql stable security definer set search_path = public as $$
  select not exists (select 1 from public.profiles where lower(username) = lower(n));
$$;
grant execute on function public.name_available(text) to anon, authenticated;

create table public.chats (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  title text not null default 'New chat',
  messages jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);
create index chats_user_updated on public.chats (user_id, updated_at desc);
alter table public.chats enable row level security;
create policy "own chats select" on public.chats for select using (user_id = auth.uid());
create policy "own chats insert" on public.chats for insert with check (user_id = auth.uid());
create policy "own chats update" on public.chats for update using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own chats delete" on public.chats for delete using (user_id = auth.uid());
