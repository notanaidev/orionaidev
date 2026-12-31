-- Holds: a use is reserved in one step before the work starts, so requests sent together can't all pass the limit.
-- add_quota turns a hold into a real use. A hold whose work failed runs out by itself; nothing here lets a user lower a count.
alter table public.usage_daily add column held integer not null default 0, add column held_until timestamptz not null default '-infinity';
alter table public.usage_daily drop constraint usage_daily_kind_check;
alter table public.usage_daily add constraint usage_daily_kind_check check (kind in ('image', 'speech', 'research', 'chat', 'title'));

-- 0: go ahead. -1: today's limit is reached. More: seconds to wait, when p_alone and an earlier hold hasn't run out.
create function public.hold_quota(p_kind text, p_amount integer, p_limit integer, p_secs integer, p_alone boolean default false) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  today date := (now() at time zone 'utc')::date;
  r public.usage_daily;
  live integer;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if p_amount is null or p_amount < 1 or p_amount > 10000 or p_limit is null or p_secs is null or p_secs < 1 or p_secs > 3600 then
    raise exception 'bad quota request';
  end if;
  insert into public.usage_daily (user_id, day, kind) values (auth.uid(), today, p_kind) on conflict do nothing;
  select * into r from public.usage_daily where user_id = auth.uid() and day = today and kind = p_kind for update; -- others wait here
  live := case when r.held_until > clock_timestamp() then r.held else 0 end;
  if r.amount + live + p_amount > p_limit then
    -- the last one may only be waiting on a hold: say wait, not "limit reached"
    if p_alone and live > 0 and r.amount + p_amount <= p_limit then return ceil(extract(epoch from r.held_until - clock_timestamp())); end if;
    return -1;
  end if;
  if p_alone and r.held_until > clock_timestamp() then return ceil(extract(epoch from r.held_until - clock_timestamp())); end if;
  update public.usage_daily set held = live + p_amount, held_until = clock_timestamp() + make_interval(secs => p_secs)
  where user_id = auth.uid() and day = today and kind = p_kind;
  return 0;
end $$;
revoke execute on function public.hold_quota(text, integer, integer, integer, boolean) from public, anon;
grant execute on function public.hold_quota(text, integer, integer, integer, boolean) to authenticated;

create or replace function public.add_quota(p_kind text, p_amount integer) returns integer
language plpgsql security definer set search_path to '' as $$
declare total integer;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if p_kind not in ('image', 'speech', 'research', 'chat', 'title') or p_amount is null or p_amount < 1 or p_amount > 10000 then
    raise exception 'bad quota request';
  end if;
  insert into public.usage_daily (user_id, day, kind, amount)
  values (auth.uid(), (now() at time zone 'utc')::date, p_kind, p_amount)
  on conflict (user_id, day, kind) do update set amount = least(public.usage_daily.amount + excluded.amount, 1000000),
    held = greatest(public.usage_daily.held - excluded.amount, 0)
  returning amount into total;
  return total;
end $$;

create or replace function public.guests_used(p_kind text, p_each integer) returns integer
language sql stable security definer set search_path to '' as $$
  select coalesce(sum(least(d.amount + case when d.held_until > now() then d.held else 0 end, greatest(p_each, 0))), 0)::int
  from public.usage_daily d join auth.users u on u.id = d.user_id
  where u.is_anonymous and d.day = (now() at time zone 'utc')::date and d.kind = p_kind;
$$;
