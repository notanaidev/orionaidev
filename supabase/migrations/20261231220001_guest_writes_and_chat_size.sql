-- Guests (anonymous accounts) keep their chats in the browser, so they have no reason to write to these tables.
do $$
declare t text; c text;
begin
  foreach t in array array['chats', 'projects', 'shares', 'memories'] loop
    foreach c in array array['insert', 'update'] loop
      execute format('create policy "no guest %s" on public.%I as restrictive for %s to authenticated with check ((select (auth.jwt()->>''is_anonymous'')::boolean) is not true)', c, t, c);
    end loop;
  end loop;
end $$;

-- One chat can hold many shrunk photos, but not unlimited data (the largest today is 1.6 MB).
alter table public.chats add constraint chats_messages_size check (octet_length(messages::text) <= 20000000);

-- Sign-up no longer asks for a username, so nothing checks whether one is free.
drop function public.name_available(text);
