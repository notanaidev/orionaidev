-- Replies people report. No policies: only the owner can read them, in the Supabase dashboard (Table Editor > reports).
create table public.reports (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  user_id uuid not null references auth.users on delete cascade,
  reason text not null check (reason in ('harmful', 'sexual', 'hateful', 'wrong', 'other')),
  note text not null default '',
  question text not null default '',
  reply text not null default '',
  model text not null default ''
);
create index reports_user_day on public.reports (user_id, created_at);
alter table public.reports enable row level security;
revoke all on public.reports from anon, authenticated;

create function public.report_reply(p_reason text, p_note text, p_question text, p_reply text, p_model text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if (select count(*) from public.reports where user_id = auth.uid() and created_at > now() - interval '1 day') >= 20 then
    raise exception 'too many reports today';
  end if;
  insert into public.reports (user_id, reason, note, question, reply, model) values (auth.uid(), p_reason,
    left(coalesce(p_note, ''), 1000), left(coalesce(p_question, ''), 8000), left(coalesce(p_reply, ''), 20000), left(coalesce(p_model, ''), 100));
end $$;
revoke execute on function public.report_reply(text, text, text, text, text) from public, anon;
grant execute on function public.report_reply(text, text, text, text, text) to authenticated;

-- "Ban user" in the Supabase dashboard stops sign-in, but a page that is already open keeps its pass for up to an hour.
-- Every message, picture, title and read-aloud is counted here first, so refusing the count stops a banned account at once.
create function public.refuse_banned() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from auth.users where id = new.user_id and banned_until > now()) then raise exception 'account banned'; end if;
  return new;
end $$;
revoke execute on function public.refuse_banned() from public, anon, authenticated;
create trigger refuse_banned before insert on public.usage_daily for each row execute function public.refuse_banned();
