create table public.connections (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  provider text not null check (provider in ('google')),
  email text,
  token text not null, -- refresh token, AES-GCM encrypted by the backend
  created_at timestamptz not null default now(),
  primary key (user_id, provider)
);
alter table public.connections enable row level security;
create policy "own connections" on public.connections for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
revoke all on public.connections from anon;
