create extension if not exists pg_trgm with schema extensions;

-- ---------- Conversation index: one searchable row per message, kept in sync with chats ----------
create table public.message_index (
  chat_id text not null references public.chats(id) on delete cascade,
  msg_idx int not null,                       -- position in chats.messages (the message ID)
  user_id uuid not null references auth.users on delete cascade,
  role text not null check (role in ('user','assistant')),
  title text not null default '',
  content text not null,
  chat_updated_at timestamptz not null,
  tsv tsvector generated always as (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', content), 'B')
  ) stored,
  primary key (chat_id, msg_idx)
);
create index message_index_tsv on public.message_index using gin (tsv);
create index message_index_user on public.message_index (user_id, chat_updated_at desc);
create index message_index_trgm on public.message_index using gin (content extensions.gin_trgm_ops);
alter table public.message_index enable row level security;
create policy "read own index" on public.message_index for select using (user_id = auth.uid());

create or replace function public.index_chat_messages()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from message_index where chat_id = new.id;
  insert into message_index (chat_id, msg_idx, user_id, role, title, content, chat_updated_at)
  select new.id, (e.i - 1)::int, new.user_id, e.m->>'role', coalesce(new.title, ''),
         left(e.m->>'content', 4000), coalesce(new.updated_at, now())
  from jsonb_array_elements(coalesce(new.messages, '[]'::jsonb)) with ordinality as e(m, i)
  where e.m->>'role' in ('user','assistant')
    and jsonb_typeof(e.m->'content') = 'string'
    and length(btrim(e.m->>'content')) > 0;
  return new;
end $$;
revoke execute on function public.index_chat_messages() from public, anon, authenticated;
create trigger chats_index_messages after insert or update of messages, title on public.chats
  for each row execute function public.index_chat_messages();

-- backfill existing chats
insert into public.message_index (chat_id, msg_idx, user_id, role, title, content, chat_updated_at)
select c.id, (e.i - 1)::int, c.user_id, e.m->>'role', coalesce(c.title, ''), left(e.m->>'content', 4000), coalesce(c.updated_at, now())
from public.chats c, jsonb_array_elements(coalesce(c.messages, '[]'::jsonb)) with ordinality as e(m, i)
where e.m->>'role' in ('user','assistant') and jsonb_typeof(e.m->'content') = 'string' and length(btrim(e.m->>'content')) > 0;

-- ---------- Memories: saved facts with category and source ----------
create table public.memories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  category text not null check (category in ('long_term','episodic','project','contextual')),
  content text not null check (length(btrim(content)) between 1 and 500),
  source_chat_id text references public.chats(id) on delete set null,
  source_msg_idx int,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  tsv tsvector generated always as (to_tsvector('english', content)) stored
);
create index memories_user on public.memories (user_id, updated_at desc);
create index memories_tsv on public.memories using gin (tsv);
alter table public.memories enable row level security;
create policy "own memories select" on public.memories for select using (user_id = auth.uid());
create policy "own memories insert" on public.memories for insert with check (user_id = auth.uid());
create policy "own memories update" on public.memories for update using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own memories delete" on public.memories for delete using (user_id = auth.uid());

-- Turn search terms into an OR'ed full-text query; terms are plain words, never raw tsquery syntax.
create or replace function public.terms_query(p_terms text[])
returns tsquery language sql immutable set search_path = public, extensions as $$
  select case when count(*) = 0 then null
              else websearch_to_tsquery('english', string_agg(t, ' or ')) end
  from (select regexp_replace(lower(btrim(x)), '[^a-z0-9\s''-]', '', 'g') as t
        from unnest(coalesce(p_terms, '{}')) x limit 12) s
  where length(t) between 2 and 60;
$$;

-- Ranked search over the caller's own messages (RLS + explicit user filter).
create or replace function public.search_history(p_terms text[], p_exclude_chat text default null, p_limit int default 12)
returns table (chat_id text, msg_idx int, title text, role text, content text, chat_updated_at timestamptz, score real)
language sql stable security invoker set search_path = public, extensions as $$
  with q as (select terms_query(p_terms) as q)
  select m.chat_id, m.msg_idx, m.title, m.role, left(m.content, 600), m.chat_updated_at,
         (ts_rank_cd(m.tsv, q.q, 32)
          + coalesce((select max(word_similarity(t, m.content)) from unnest(p_terms) t where length(t) > 3), 0) * 0.15
         )::real as score
  from message_index m, q
  where m.user_id = auth.uid()
    and (p_exclude_chat is null or m.chat_id <> p_exclude_chat)
    and q.q is not null
    and (m.tsv @@ q.q or exists (select 1 from unnest(p_terms) t where length(t) > 3 and t <% m.content))
  order by score desc
  limit least(greatest(coalesce(p_limit, 12), 1), 30);
$$;

-- Ranked search over the caller's saved memories.
create or replace function public.search_memories(p_terms text[], p_limit int default 8)
returns table (id uuid, category text, content text, source_chat_id text, source_msg_idx int, updated_at timestamptz, score real)
language sql stable security invoker set search_path = public, extensions as $$
  with q as (select terms_query(p_terms) as q)
  select mm.id, mm.category, mm.content, mm.source_chat_id, mm.source_msg_idx, mm.updated_at,
         (ts_rank_cd(mm.tsv, q.q, 32) + coalesce((select max(word_similarity(t, mm.content)) from unnest(p_terms) t where length(t) > 3), 0) * 0.2)::real
  from memories mm, q
  where mm.user_id = auth.uid() and q.q is not null
    and (mm.tsv @@ q.q or exists (select 1 from unnest(p_terms) t where length(t) > 3 and t <% mm.content))
  order by 7 desc
  limit least(greatest(coalesce(p_limit, 8), 1), 20);
$$;

-- Save with duplicate detection: a near-identical memory is updated instead of duplicated,
-- which also lets newer facts replace contradicting older wording of the same thing.
create or replace function public.save_memory(p_content text, p_category text default 'long_term', p_chat_id text default null, p_msg_idx int default null)
returns json language plpgsql security invoker set search_path = public, extensions as $$
declare
  v_content text := left(btrim(coalesce(p_content, '')), 500);
  v_existing record;
  v_id uuid;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if length(v_content) = 0 then return json_build_object('action', 'skipped'); end if;
  if p_category not in ('long_term','episodic','project','contextual') then p_category := 'long_term'; end if;
  if p_chat_id is not null and not exists (select 1 from chats where id = p_chat_id and user_id = auth.uid()) then
    p_chat_id := null; p_msg_idx := null;
  end if;
  select id, content, similarity(content, v_content) as sim into v_existing
  from memories where user_id = auth.uid() and similarity(content, v_content) > 0.55
  order by similarity(content, v_content) desc limit 1;
  if found then
    update memories set content = v_content, category = p_category,
      source_chat_id = coalesce(p_chat_id, source_chat_id), source_msg_idx = coalesce(p_msg_idx, source_msg_idx), updated_at = now()
    where id = v_existing.id;
    return json_build_object('action', 'updated', 'id', v_existing.id, 'previous', v_existing.content);
  end if;
  insert into memories (category, content, source_chat_id, source_msg_idx)
  values (p_category, v_content, p_chat_id, p_msg_idx) returning id into v_id;
  return json_build_object('action', 'saved', 'id', v_id);
end $$;

-- Forget: delete only the caller's best-matching memories (max 3, above a relevance floor).
create or replace function public.forget_memories(p_terms text[])
returns json language plpgsql security invoker set search_path = public, extensions as $$
declare v_deleted json;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  with hits as (
    select id from search_memories(p_terms, 3) where score >= 0.05
  ), del as (
    delete from memories where user_id = auth.uid() and id in (select id from hits) returning content
  )
  select coalesce(json_agg(content), '[]'::json) into v_deleted from del;
  return json_build_object('deleted', v_deleted);
end $$;

grant execute on function public.terms_query(text[]) to authenticated;
grant execute on function public.search_history(text[], text, int) to authenticated;
grant execute on function public.search_memories(text[], int) to authenticated;
grant execute on function public.save_memory(text, text, text, int) to authenticated;
grant execute on function public.forget_memories(text[]) to authenticated;
revoke execute on function public.search_history(text[], text, int) from anon;
revoke execute on function public.search_memories(text[], int) from anon;
revoke execute on function public.save_memory(text, text, text, int) from anon;
revoke execute on function public.forget_memories(text[]) from anon;
