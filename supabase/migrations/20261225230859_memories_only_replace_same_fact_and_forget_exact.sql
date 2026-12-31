-- Replace a memory only when it is the same fact, or the new one extends it. Similar wording is not enough:
-- "sister is allergic to peanuts" must not overwrite "brother is allergic to peanuts".
create or replace function public.save_memory(p_content text, p_category text default 'long_term', p_chat_id text default null, p_msg_idx integer default null)
returns json language plpgsql set search_path to 'public', 'extensions' as $function$
declare
  v_content text := left(btrim(coalesce(p_content, '')), 500);
  v_norm text := btrim(regexp_replace(lower(v_content), '[[:space:][:punct:]]+', ' ', 'g'));
  v_existing record;
  v_id uuid;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if length(v_content) = 0 then return json_build_object('action', 'skipped'); end if;
  if p_category not in ('long_term','episodic','project','contextual') then p_category := 'long_term'; end if;
  if p_chat_id is not null and not exists (select 1 from chats where id = p_chat_id and user_id = auth.uid()) then
    p_chat_id := null; p_msg_idx := null;
  end if;
  select id, content into v_existing from memories
  where user_id = auth.uid() and length(v_norm) > 0
    and starts_with(v_norm || ' ', btrim(regexp_replace(lower(content), '[[:space:][:punct:]]+', ' ', 'g')) || ' ')
  order by length(content) desc limit 1;
  if found then
    update memories set content = v_content, category = p_category,
      source_chat_id = coalesce(p_chat_id, source_chat_id), source_msg_idx = coalesce(p_msg_idx, source_msg_idx), updated_at = now()
    where id = v_existing.id;
    return json_build_object('action', 'updated', 'id', v_existing.id, 'previous', v_existing.content);
  end if;
  insert into memories (category, content, source_chat_id, source_msg_idx)
  values (p_category, v_content, p_chat_id, p_msg_idx) returning id into v_id;
  return json_build_object('action', 'saved', 'id', v_id);
end $function$;

-- Delete only memories that contain every given word (any word form), at most 3.
create or replace function public.forget_memories(p_terms text[])
returns json language plpgsql set search_path to 'public', 'extensions' as $function$
declare v_deleted json;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  with hits as (
    select id from memories m
    where user_id = auth.uid() and (
      select count(q) > 0 and bool_and(m.tsv @@ q)
      from (select terms_query(array[x]) as q from unnest(p_terms) x) z where numnode(q) > 0)
    order by updated_at desc limit 3
  ), del as (
    delete from memories where user_id = auth.uid() and id in (select id from hits) returning content
  )
  select coalesce(json_agg(content), '[]'::json) into v_deleted from del;
  return json_build_object('deleted', v_deleted);
end $function$;
