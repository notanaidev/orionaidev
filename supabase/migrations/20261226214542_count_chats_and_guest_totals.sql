do $$ declare c text; begin
  select conname into c from pg_constraint where conrelid = 'public.usage_daily'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%kind%';
  execute format('alter table public.usage_daily drop constraint %I', c);
end $$;
alter table public.usage_daily add constraint usage_daily_kind_check check (kind in ('image', 'speech', 'research', 'chat'));

create or replace function public.add_quota(p_kind text, p_amount integer) returns integer
language plpgsql security definer set search_path to '' as $function$
declare total integer;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if p_kind not in ('image', 'speech', 'research', 'chat') or p_amount is null or p_amount < 1 or p_amount > 10000 then
    raise exception 'bad quota request';
  end if;
  insert into public.usage_daily (user_id, day, kind, amount)
  values (auth.uid(), (now() at time zone 'utc')::date, p_kind, p_amount)
  on conflict (user_id, day, kind) do update set amount = least(public.usage_daily.amount + excluded.amount, 1000000)
  returning amount into total;
  return total;
end $function$;

-- What all guests together used today. A guest can start over by clearing the browser, so a limit per guest isn't enough.
-- p_each caps what one guest adds, so one guest hammering the API can't use up everyone's share alone.
create or replace function public.guests_used(p_kind text, p_each integer) returns integer
language sql stable security definer set search_path to '' as $function$
  select coalesce(sum(least(d.amount, greatest(p_each, 0))), 0)::int
  from public.usage_daily d join auth.users u on u.id = d.user_id
  where u.is_anonymous and d.day = (now() at time zone 'utc')::date and d.kind = p_kind;
$function$;
revoke execute on function public.guests_used(text, integer) from public, anon;
grant execute on function public.guests_used(text, integer) to authenticated;
