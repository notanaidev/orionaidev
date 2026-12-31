-- Daily usage per person (pictures, read-aloud characters, Deep Research reports), so limits survive server restarts.
create table public.usage_daily (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  kind text not null check (kind in ('image', 'speech', 'research')),
  amount integer not null default 0,
  primary key (user_id, day, kind)
);
alter table public.usage_daily enable row level security; -- no policies: only the two functions below touch it

-- How much of a kind the signed-in user has used today (UTC).
create function public.quota_used(p_kind text) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce((select amount from public.usage_daily
    where user_id = auth.uid() and day = (now() at time zone 'utc')::date and kind = p_kind), 0);
$$;

-- Add to today's count. Add-only on purpose: a user calling this directly can raise their own count, never lower it.
create function public.add_quota(p_kind text, p_amount integer) returns integer
language plpgsql security definer set search_path = '' as $$
declare total integer;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if p_kind not in ('image', 'speech', 'research') or p_amount is null or p_amount < 1 or p_amount > 10000 then
    raise exception 'bad quota request';
  end if;
  insert into public.usage_daily (user_id, day, kind, amount)
  values (auth.uid(), (now() at time zone 'utc')::date, p_kind, p_amount)
  on conflict (user_id, day, kind) do update set amount = public.usage_daily.amount + excluded.amount
  returning amount into total;
  return total;
end $$;

revoke all on function public.quota_used(text) from public, anon;
revoke all on function public.add_quota(text, integer) from public, anon;
grant execute on function public.quota_used(text) to authenticated;
grant execute on function public.add_quota(text, integer) to authenticated;
