-- Leafsong / Kobo Chat compatibility layer
-- Run this whole file in Supabase SQL Editor.
-- The browser app still uses Firebase-style paths, while these RPCs store the
-- same tree in one Postgres table. Do not put a service_role key in the site.

create table if not exists public.rtdb_nodes (
  path text primary key check (length(path) > 0),
  value jsonb not null,
  updated_at timestamptz not null default now()
);

create index if not exists rtdb_nodes_path_prefix_idx
  on public.rtdb_nodes (path text_pattern_ops);

alter table public.rtdb_nodes enable row level security;

-- The table is intentionally inaccessible directly. Only the narrowly-shaped
-- RPCs below are exposed to the browser's publishable/anon key.
revoke all on table public.rtdb_nodes from anon, authenticated;

create or replace function public.rtdb_get(p_path text)
returns table(path text, value jsonb)
language sql
security definer
set search_path = public
as $$
  select n.path, n.value
  from public.rtdb_nodes n
  where n.path = trim(both '/' from coalesce(p_path, ''))
     or n.path like trim(both '/' from coalesce(p_path, '')) || '/%'
  order by n.path;
$$;

create or replace function public.rtdb_query(
  p_path text,
  p_limit integer default 30,
  p_end text default null
)
returns table(path text, value jsonb)
language sql
security definer
set search_path = public
as $$
  with base as (
    select trim(both '/' from coalesce(p_path, '')) as prefix
  ),
  children as (
    select distinct split_part(substr(n.path, length(b.prefix) + 2), '/', 1) as child
    from public.rtdb_nodes n cross join base b
    where n.path like b.prefix || '/%'
      and (p_end is null or split_part(substr(n.path, length(b.prefix) + 2), '/', 1) <= p_end)
    order by child desc
    limit greatest(coalesce(p_limit, 30), 1)
  )
  select n.path, n.value
  from public.rtdb_nodes n cross join base b
  join children c on split_part(substr(n.path, length(b.prefix) + 2), '/', 1) = c.child
  where n.path like b.prefix || '/%'
  order by n.path;
$$;

create or replace function public.rtdb_write(
  p_deletes text[] default '{}',
  p_rows jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
  declare item jsonb; delete_path text; row_path text; row_value jsonb;
begin
  if p_deletes is not null then
    foreach delete_path in array p_deletes loop
      delete from public.rtdb_nodes
       where path = trim(both '/' from delete_path)
          or path like trim(both '/' from delete_path) || '/%';
    end loop;
  end if;

  for item in select value from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    row_path := trim(both '/' from item->>'path');
    row_value := item->'value';
    -- The shim uses this sentinel for Firebase server timestamps.
    if row_value = '"__SV_TS__"'::jsonb then
      row_value := to_jsonb((extract(epoch from clock_timestamp()) * 1000)::bigint);
    end if;
    if row_path is not null and length(row_path) > 0 and row_value is not null then
      insert into public.rtdb_nodes(path, value, updated_at)
      values (row_path, row_value, now())
      on conflict (path) do update
        set value = excluded.value, updated_at = excluded.updated_at;
    end if;
  end loop;

  return jsonb_build_object('ok', true);
end;
$$;

grant usage on schema public to anon, authenticated;
grant execute on function public.rtdb_get(text) to anon, authenticated;
grant execute on function public.rtdb_query(text, integer, text) to anon, authenticated;
grant execute on function public.rtdb_write(text[], jsonb) to anon, authenticated;

-- Optional: uncomment only if you want to start with an empty tree.
-- truncate table public.rtdb_nodes;
