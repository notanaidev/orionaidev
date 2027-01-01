-- Undoes reports_and_bans. Stops instead of deleting if anyone has sent a report.
do $$ begin
  if exists (select 1 from public.reports) then raise exception 'reports holds real reports'; end if;
end $$;
drop trigger refuse_banned on public.usage_daily;
drop function public.refuse_banned();
drop function public.report_reply(text, text, text, text, text);
drop table public.reports;
