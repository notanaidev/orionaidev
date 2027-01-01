-- Scheduled asks: a question Orion answers by itself ("every morning, the hockey scores"). Each has its own chat, where the answers wait.
-- Every minute the database picks at most one that is due and calls Orion's server with a one-time id. The server uses that id to read
-- the question and hand in the answer, so it needs no key that can see everyone's data.
create extension if not exists pg_cron;
create extension if not exists pg_net;

create table public.asks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  question text not null check (char_length(trim(question)) between 1 and 500),
  days smallint[] not null check (cardinality(days) between 1 and 7 and days <@ array[0,1,2,3,4,5,6]::smallint[]), -- 0 is Sunday
  at_time time not null,
  tz text not null,
  paused boolean not null default false,
  unread integer not null default 0 check (unread >= 0), -- answers since its chat was last opened; at 3 it waits, so nobody's tokens go on answers no one reads
  chat_id text references public.chats on delete set null,
  next_run timestamptz not null,
  run uuid unique, -- the one-time id while an answer is being written
  run_at timestamptz,
  tries smallint not null default 0,
  created_at timestamptz not null default now()
);
create index asks_user_idx on public.asks (user_id);
create index asks_due_idx on public.asks (next_run);
create index asks_chat_idx on public.asks (chat_id);
alter table public.asks enable row level security;
-- People set the question and the times; the rest is only changed by the functions below.
revoke all on public.asks from anon, authenticated;
grant select (id, question, days, at_time, tz, paused, unread, chat_id, next_run, created_at), delete on public.asks to authenticated;
grant insert (question, days, at_time, tz), update (question, days, at_time, tz, paused, unread) on public.asks to authenticated;
create policy "own asks select" on public.asks for select to authenticated using (user_id = (select auth.uid()));
create policy "own asks insert" on public.asks for insert to authenticated with check (
  user_id = (select auth.uid()) and (select (auth.jwt()->>'is_anonymous')::boolean) is not true);
create policy "own asks update" on public.asks for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own asks delete" on public.asks for delete to authenticated using (user_id = (select auth.uid()));

-- The next time an ask is due, in the person's own time zone (so clock changes don't move it).
create function public.ask_next(p_days smallint[], p_time time, p_tz text) returns timestamptz
language sql stable set search_path = '' as $$
  select min(t) from (
    select ((now() at time zone p_tz)::date + n + p_time) at time zone p_tz as t,
      extract(dow from (now() at time zone p_tz)::date + n)::smallint as day
    from generate_series(0, 7) n) x
  where t > now() and day = any (p_days);
$$;

-- Keeps the limit of 3 each, and sets the next time.
create function public.ask_schedule() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtext('asks' || new.user_id));
    if (select count(*) from public.asks where user_id = new.user_id) >= 3 then raise exception 'You can have 3 scheduled asks.'; end if;
  elsif (new.days, new.at_time, new.tz, new.paused) is not distinct from (old.days, old.at_time, old.tz, old.paused)
    and new.unread <= old.unread and old.unread < 3 then
    return new; -- opening the chat doesn't skip an answer that is due right now
  end if;
  new.next_run := public.ask_next(new.days, new.at_time, new.tz);
  return new;
end $$;
create trigger ask_schedule before insert or update of question, days, at_time, tz, paused, unread on public.asks
  for each row execute function public.ask_schedule();

alter table public.usage_daily drop constraint usage_daily_kind_check;
alter table public.usage_daily add constraint usage_daily_kind_check check (kind in ('image', 'speech', 'research', 'chat', 'title', 'ask'));

-- shortcut: one ask a minute, so the shared model limits are left for people chatting; raise it when more than about 50 fall in the same hour.
create function public.run_due_ask() returns void
language plpgsql security definer set search_path = '' as $$
declare a public.asks;
begin
  -- Given up on after 3 tries: on to its next time.
  update public.asks set tries = 0, run = null, next_run = public.ask_next(days, at_time, tz)
  where tries >= 3 and run_at < now() - interval '5 minutes';
  select * into a from public.asks k
  where not k.paused and k.unread < 3 and k.next_run <= now() and k.tries < 3 and (k.run_at is null or k.run_at < now() - interval '5 minutes')
    -- at most 9 runs a day each, tries included, so moving the time over and over can't use up the models
    and coalesce((select d.amount from public.usage_daily d where d.user_id = k.user_id and d.day = (now() at time zone 'utc')::date and d.kind = 'ask'), 0) < 9
  order by k.next_run limit 1 for update skip locked;
  if a.id is null then return; end if;
  update public.asks set run = gen_random_uuid(), run_at = now(), tries = tries + 1 where id = a.id returning * into a;
  insert into public.usage_daily (user_id, day, kind, amount) values (a.user_id, (now() at time zone 'utc')::date, 'ask', 1)
  on conflict (user_id, day, kind) do update set amount = public.usage_daily.amount + 1;
  perform net.http_post(url := 'https://orion-api.penpying.workers.dev/api/ask', body := jsonb_build_object('run', a.run), timeout_milliseconds := 120000);
end $$;

-- The question behind a one-time id.
create function public.claim_ask(p_run uuid) returns table (user_id uuid, question text, tz text)
language sql stable security definer set search_path = '' as $$
  select a.user_id, a.question, a.tz from public.asks a where a.run = p_run and a.run_at > now() - interval '5 minutes';
$$;

-- Puts the answer in the ask's own chat (made the first time, or again if it was deleted) and sets the next time.
create function public.finish_ask(p_run uuid, p_reply jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  a public.asks;
  turn jsonb;
begin
  select * into a from public.asks where run = p_run for update;
  if a.id is null then return false; end if;
  if jsonb_typeof(p_reply->'content') is distinct from 'string' or octet_length(p_reply::text) > 100000 then raise exception 'bad answer'; end if;
  turn := jsonb_build_array(
    jsonb_build_object('role', 'user', 'content', to_char(now() at time zone a.tz, 'FMDay, FMMonth FMDD') || ': ' || a.question),
    p_reply || '{"role": "assistant"}');
  update public.chats set messages = messages || turn, updated_at = now() where id = a.chat_id and user_id = a.user_id;
  if not found then
    a.chat_id := gen_random_uuid()::text;
    insert into public.chats (id, user_id, title, messages) values (a.chat_id, a.user_id, left(a.question, 60), turn);
  end if;
  update public.asks set chat_id = a.chat_id, unread = unread + 1, run = null, run_at = null, tries = 0 where id = a.id; -- the trigger sets next_run
  return true;
end $$;

revoke execute on function public.ask_next(smallint[], time, text), public.ask_schedule(), public.run_due_ask(), public.claim_ask(uuid), public.finish_ask(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.claim_ask(uuid), public.finish_ask(uuid, jsonb) to anon;

select cron.schedule('scheduled-asks', '* * * * *', 'select public.run_due_ask()');
-- cron keeps a line for every run; a week is plenty
select cron.schedule('scheduled-asks-log', '0 4 * * *', $$delete from cron.job_run_details where end_time < now() - interval '7 days'$$);
