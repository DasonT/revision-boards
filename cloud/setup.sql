-- What the app keeps online: boards and notebooks, the strokes on them, who may
-- open them, and how each person has filed them.
--
-- None of these tables can be read from the web. The only way in is the functions
-- at the end that start with "board_". Each finds out who is asking from their
-- login, which Supabase has checked, and refuses anything that is not theirs.
--
-- Safe to run again: it only adds what is missing.

create schema if not exists whiteboard;
revoke all on schema whiteboard from public;

create table if not exists whiteboard.boards (
  id text primary key,
  kind text not null default 'board' check (kind in ('board', 'notebook')),
  code text unique,                     -- what others type to ask to join; made when first shared
  room text not null default replace(gen_random_uuid()::text, '-', ''), -- where live strokes are passed on; changes when someone goes
  made bigint not null default (extract(epoch from clock_timestamp()) * 1000)::bigint,
  v bigint not null default 0,          -- goes up by one with every change
  settings jsonb not null default '{}', -- name and paper
  settings_v bigint not null default 0, -- the change that last set them
  n bigint not null default 0,          -- strokes on it
  size bigint not null default 0,       -- bytes they take up
  forgot bigint not null default 0,     -- rubbed-out strokes are forgotten up to this change
  changed timestamptz not null default now(),
  gone timestamptz,                     -- in Trash until the owner restores it or deletes it forever
  preview text,                         -- a small picture for the library
  preview_v bigint not null default 0
);

create table if not exists whiteboard.strokes (
  board text not null references whiteboard.boards on delete cascade,
  id text not null,
  v bigint not null,                    -- the change that last added it or rubbed it out
  d json,                               -- the stroke as ink.js packs it; null once rubbed out
  primary key (board, id)
);
create index if not exists strokes_by_change on whiteboard.strokes (board, v);

-- Folders belong to one person. Filing a shared board does not move it for others.
create table if not exists whiteboard.folders (
  id uuid primary key default gen_random_uuid(),
  person uuid not null references auth.users on delete cascade,
  name text not null,
  inside uuid references whiteboard.folders on delete set null
);
create index if not exists folders_by_person on whiteboard.folders (person);

-- Who may open a board. Everyone here can write on it; the owner also decides who joins.
create table if not exists whiteboard.members (
  board text not null references whiteboard.boards on delete cascade,
  person uuid not null references auth.users on delete cascade,
  role text not null check (role in ('owner', 'co-owner')),
  folder uuid references whiteboard.folders on delete set null,
  since timestamptz not null default now(),
  primary key (board, person)
);
create index if not exists members_by_person on whiteboard.members (person);

-- People who typed a code and are waiting for the owner's answer.
create table if not exists whiteboard.requests (
  board text not null references whiteboard.boards on delete cascade,
  person uuid not null references auth.users on delete cascade,
  at timestamptz not null default now(),
  declined timestamptz,
  primary key (board, person)
);
create index if not exists requests_by_person on whiteboard.requests (person);

-- Codes that led nowhere, for an hour, so that nobody can try them all.
create table if not exists whiteboard.misses (
  person uuid not null references auth.users on delete cascade,
  at timestamptz not null default now()
);

/* ---------- who is asking ---------- */

create or replace function whiteboard.me() returns uuid
language plpgsql stable set search_path = ''
as $$
begin
  if auth.uid() is null then raise sqlstate 'PT401' using message = 'sign in first'; end if;
  return auth.uid();
end;
$$;

/** Their role on this board. Refuses if they have none. */
create or replace function whiteboard.role_on(_board text) returns text
language plpgsql stable set search_path = ''
as $$
declare _role text;
begin
  select m.role into _role from whiteboard.members m join whiteboard.boards b on b.id = m.board
  where m.board = _board and m.person = whiteboard.me() and b.gone is null;
  if _role is null then raise sqlstate 'PT403' using message = 'not your board'; end if;
  return _role;
end;
$$;

create or replace function whiteboard.must_own(_board text) returns void
language plpgsql stable set search_path = ''
as $$
begin
  if whiteboard.role_on(_board) <> 'owner' then
    raise sqlstate 'PT403' using message = 'only the owner can do that';
  end if;
end;
$$;

/* ---------- writing ---------- */

-- One call does both halves: it stores what changed on this device, and returns
-- what has changed elsewhere since the last change this device knows about.
create or replace function public.board_sync(
  board text,
  since bigint default 0,     -- the last change this device has
  made bigint default null,   -- which life of the board that was (see "all" below)
  forgot bigint default null, -- part-way through fetching a whole board: what it said at the start
  adds json default '[]',     -- strokes added: [[id, stroke], ...], or [id, stroke, 1] to undo a rub-out
  dels json default '[]',     -- strokes rubbed out: [id, ...]
  settings jsonb default null -- { name, paper }, and for a new one also { kind, folder }
) returns json
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  _me constant uuid := whiteboard.me();
  _board constant text := board_sync.board;
  _since bigint := coalesce(board_sync.since, 0);
  _settings jsonb := board_sync.settings;
  _writing boolean;
  _all boolean;
  _before record;
  _after record;
  _upto bigint;
  _cut bigint;
  _refused json := '[]';
  b whiteboard.boards;
begin
  if _board is null or _board !~ '^[A-Za-z0-9_-]{22}$' then
    raise sqlstate 'PT400' using message = 'not a board';
  end if;
  if json_array_length(adds) + json_array_length(dels) > 1000 or octet_length(adds::text) > 2000000 then
    raise sqlstate 'PT413' using message = 'too much at once';
  end if;

  _writing := json_array_length(adds) > 0 or json_array_length(dels) > 0 or _settings is not null;
  if not exists (select from whiteboard.boards where id = _board) then
    if not _writing then
      return json_build_object('v', 0, 'now', 0, 'n', 0, 'made', null, 'all', true, 'forgot', 0, 'refused', _refused, 's', '[]'::json);
    end if;
    if (select count(*) from whiteboard.members where person = _me and role = 'owner') >= 1000 then
      raise sqlstate 'PT507' using message = 'too many boards';
    end if;
    -- Whoever writes on a new board first owns it.
    insert into whiteboard.boards (id, kind)
    values (_board, case when _settings->>'kind' = 'notebook' then 'notebook' else 'board' end)
    on conflict do nothing;
    if found then
      insert into whiteboard.members (board, person, role, folder) values (_board, _me, 'owner',
        (select f.id from whiteboard.folders f where f.person = _me and f.id::text = _settings->>'folder'));
    end if;
  end if;
  perform whiteboard.role_on(_board);

  if _writing then
    -- Taking the next number locks the board until this call ends, so changes
    -- are numbered in the order they become visible and none can be skipped.
    update whiteboard.boards t set v = t.v + 1, changed = now()
    where t.id = _board and t.gone is null returning t.* into b;
    if b.id is null then raise sqlstate 'PT403' using message = 'not your board'; end if;

    select count(s.d) n, coalesce(sum(octet_length(s.d::text)), 0) size into _before
    from whiteboard.strokes s
    where s.board = _board and s.id in (
      select a->>0 from json_array_elements(adds) a
      union all select json_array_elements_text(dels)
    );

    insert into whiteboard.strokes as s (board, id, v, d)
    select distinct on (a->>0) _board, a->>0, b.v, a->1
    from json_array_elements(adds) a
    where json_typeof(a->1) = 'array' and length(a->>0) between 1 and 16
    -- Only undo may bring back a stroke that was rubbed out. Otherwise this is a
    -- save being repeated because its answer got lost, and someone has since
    -- rubbed the stroke out.
    on conflict (board, id) do update set v = excluded.v, d = excluded.d
      where s.d is not null or s.id in (select a->>0 from json_array_elements(adds) a where a->>2 = '1');
    select coalesce(json_agg(s.id), '[]') into _refused from whiteboard.strokes s
    where s.board = _board and s.d is null and s.id in (select a->>0 from json_array_elements(adds) a);

    -- Remember these even if they are not here, because someone may still be about
    -- to send them: everyone puts back what they have if this copy is ever lost.
    insert into whiteboard.strokes as s (board, id, v, d)
    select _board, i, b.v, null
    from (select distinct json_array_elements_text(dels) i) d
    where length(i) between 1 and 16
    on conflict (board, id) do update set v = excluded.v, d = null
      where s.d is not null;

    select count(s.d) n, coalesce(sum(octet_length(s.d::text)), 0) size into _after
    from whiteboard.strokes s where s.board = _board and s.v = b.v;
    update whiteboard.boards t set
      n = t.n + _after.n - _before.n,
      size = t.size + _after.size - _before.size,
      settings = case when _settings is null then t.settings else t.settings || jsonb_strip_nulls(jsonb_build_object(
        'name', left(_settings->>'name', 80), 'paper', left(_settings->>'paper', 10))) end,
      settings_v = case when _settings is null then t.settings_v else t.v end
    where t.id = _board returning t.* into b;
    if b.size > 20000000 and _after.size > _before.size then
      raise sqlstate 'PT507' using message = 'board full';
    end if;

    -- Now and then, forget strokes that were rubbed out long ago.
    if b.v % 1000 = 0 and b.v > 5000 then
      delete from whiteboard.strokes s where s.board = _board and s.d is null and s.v <= b.v - 5000;
      update whiteboard.boards t set forgot = b.v - 5000 where t.id = _board returning t.* into b;
    end if;
  else
    select t.* into b from whiteboard.boards t where t.id = _board;
  end if;

  -- "all" means the list starts from nothing: whatever is not in it is gone.
  _all := _since <= 0 or _since > b.v or b.made is distinct from board_sync.made
    or (_since < b.forgot and b.forgot is distinct from board_sync.forgot);
  if _all then _since := 0; end if;

  -- A page at a time, never splitting a change. No change touches more than
  -- 1000 strokes, so a page of 1500 always gets somewhere.
  _upto := case when _writing then b.v - 1 else b.v end;
  select s.v into _cut from whiteboard.strokes s
  where s.board = _board and s.v > _since and s.v <= _upto and (s.d is not null or not _all)
  order by s.v offset 1500 limit 1;
  if _cut is not null then _upto := _cut - 1; end if;

  return json_build_object(
    'v', case when _cut is null then b.v else _upto end, -- everything up to this change is here
    'now', b.v,                                          -- the board's latest change
    'n', b.n,                                            -- strokes on it after that
    'made', b.made,
    'room', b.room,
    'all', _all,
    'forgot', b.forgot,
    'refused', _refused,                                 -- added strokes it did not keep: rubbed out before
    'settings', case when _all or b.settings_v > _since then b.settings || jsonb_build_object('kind', b.kind) end,
    's', (select coalesce(json_agg(json_build_array(s.id, s.v, s.d) order by s.v), '[]'::json)
      from whiteboard.strokes s
      where s.board = _board and s.v > _since and s.v <= _upto and (s.d is not null or not _all))
  );
end;
$$;

/* ---------- the library ---------- */

-- Everything on this person's home page.
create or replace function public.board_mine() returns json
language plpgsql stable security definer set search_path = ''
as $$
declare _me constant uuid := whiteboard.me();
begin
  return json_build_object(
    'boards', (select coalesce(json_agg(json_build_object(
        'id', b.id, 'kind', b.kind, 'name', b.settings->>'name', 'paper', b.settings->>'paper',
        'code', b.code, 'role', m.role, 'folder', m.folder, 'n', b.n, 'pv', b.preview_v,
        'changed', (extract(epoch from b.changed) * 1000)::bigint,
        'people', (select count(*) from whiteboard.members o where o.board = b.id)
      )), '[]') from whiteboard.members m join whiteboard.boards b on b.id = m.board
      where m.person = _me and b.gone is null),
    -- Only the owner sees these, even on a shared board. Keep the timestamp
    -- at full precision so a confirmation only applies to this trip to Trash.
    'trash', (select coalesce(json_agg(json_build_object(
        'id', b.id, 'kind', b.kind, 'name', b.settings->>'name', 'folder', m.folder,
        'role', m.role, 'n', b.n, 'pv', b.preview_v, 'trashed', b.gone,
        'paper', b.settings->>'paper', 'changed', (extract(epoch from b.changed) * 1000)::bigint
      ) order by b.gone desc), '[]') from whiteboard.members m join whiteboard.boards b on b.id = m.board
      where m.person = _me and m.role = 'owner' and b.gone is not null),
    'folders', (select coalesce(json_agg(json_build_object('id', f.id, 'name', f.name, 'inside', f.inside) order by lower(f.name), f.id), '[]')
      from whiteboard.folders f where f.person = _me),
    -- Codes they typed that the owner has yet to answer.
    'asked', (select coalesce(json_agg(b.code order by r.at), '[]')
      from whiteboard.requests r join whiteboard.boards b on b.id = r.board
      where r.person = _me and r.declined is null and b.gone is null),
    -- People waiting for an answer from them.
    'wanting', (select coalesce(json_agg(json_build_object(
        'board', b.id, 'name', b.settings->>'name', 'kind', b.kind, 'person', r.person, 'email', u.email) order by r.at), '[]')
      from whiteboard.requests r
      join whiteboard.members m on m.board = r.board and m.person = _me and m.role = 'owner'
      join whiteboard.boards b on b.id = r.board and b.gone is null
      join auth.users u on u.id = r.person
      where r.declined is null)
  );
end;
$$;

-- Pictures for the cards.
create or replace function public.board_previews(boards text[]) returns json
language sql stable security definer set search_path = ''
as $$
  select coalesce(json_agg(json_build_object('id', b.id, 'pv', b.preview_v, 'src', b.preview)), '[]')
  from whiteboard.boards b join whiteboard.members m on m.board = b.id and m.person = whiteboard.me()
  where b.id = any (board_previews.boards[1:40]) and (b.gone is null or m.role = 'owner') and b.preview is not null;
$$;

create or replace function public.board_set_preview(board text, src text) returns bigint
language plpgsql security definer set search_path = ''
as $$
declare _pv bigint;
begin
  perform whiteboard.role_on(board_set_preview.board);
  if length(src) > 100000 or src !~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$' then
    raise sqlstate 'PT400' using message = 'not a picture';
  end if;
  update whiteboard.boards b set preview = src, preview_v = b.preview_v + 1
  where b.id = board_set_preview.board and b.gone is null returning b.preview_v into _pv;
  return _pv;
end;
$$;

-- Make a folder, or change its name.
create or replace function public.board_folder(name text, inside uuid default null, folder uuid default null) returns uuid
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  _me constant uuid := whiteboard.me();
  _name constant text := left(trim(board_folder.name), 80);
  _id uuid;
begin
  if coalesce(_name, '') = '' then raise sqlstate 'PT400' using message = 'a folder needs a name'; end if;
  if board_folder.folder is not null then
    update whiteboard.folders f set name = _name where f.id = board_folder.folder and f.person = _me returning f.id into _id;
    return _id;
  end if;
  if (select count(*) from whiteboard.folders f where f.person = _me) >= 500 then
    raise sqlstate 'PT507' using message = 'too many folders';
  end if;
  insert into whiteboard.folders (person, name, inside) values (_me, _name,
    (select f.id from whiteboard.folders f where f.id = board_folder.inside and f.person = _me))
  returning id into _id;
  return _id;
end;
$$;

-- Take a folder away. What was in it moves up to where the folder was.
create or replace function public.board_unfolder(folder uuid) returns void
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  _me constant uuid := whiteboard.me();
  _up uuid;
begin
  select f.inside into _up from whiteboard.folders f where f.id = board_unfolder.folder and f.person = _me;
  if not found then return; end if;
  update whiteboard.members m set folder = _up where m.person = _me and m.folder = board_unfolder.folder;
  update whiteboard.folders f set inside = _up where f.person = _me and f.inside = board_unfolder.folder;
  delete from whiteboard.folders f where f.id = board_unfolder.folder and f.person = _me;
end;
$$;

-- Move a board, or a folder, into a folder. With null, back to the top.
create or replace function public.board_file(into_folder uuid, board text default null, folder uuid default null) returns void
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  _me constant uuid := whiteboard.me();
  _to constant uuid := board_file.into_folder;
begin
  -- One move at a time, so that two at once cannot put folders inside each other.
  perform from whiteboard.folders f where f.person = _me order by f.id for update;
  if _to is not null and not exists (select from whiteboard.folders f where f.id = _to and f.person = _me) then
    raise sqlstate 'PT400' using message = 'no such folder';
  end if;
  if board_file.board is not null then
    update whiteboard.members m set folder = _to where m.board = board_file.board and m.person = _me;
  end if;
  if board_file.folder is not null then
    if board_file.folder in (
      with recursive up as (
        select f.id, f.inside from whiteboard.folders f where f.id = _to
        union select f.id, f.inside from whiteboard.folders f join up on f.id = up.inside
      ) select id from up
    ) then
      raise sqlstate 'PT400' using message = 'a folder cannot go inside itself';
    end if;
    update whiteboard.folders f set inside = _to where f.id = board_file.folder and f.person = _me;
  end if;
end;
$$;

/* ---------- sharing ---------- */

-- The code of a board, for those who are on it.
create or replace function public.board_share(board text) returns text
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  _board constant text := board_share.board;
  _random bytea;
  _code text;
begin
  perform whiteboard.role_on(_board);
  perform 1 from whiteboard.boards where id = _board and gone is null for update;
  if not found then raise sqlstate 'PT403' using message = 'not your board'; end if;
  loop
    select code into _code from whiteboard.boards where id = _board;
    exit when _code is not null;
    -- Without vowels, so that it never spells anything.
    _random := uuid_send(gen_random_uuid());
    select string_agg(substr('BCDFGHJKLMNPQRSTVWXYZ', get_byte(_random, i) % 21 + 1, 1), '') into _code
    from unnest(array[0, 1, 2, 3, 4, 5]) i;
    begin
      update whiteboard.boards set code = _code where id = _board and code is null;
    exception when unique_violation then null; -- another board has it, so try again
    end;
  end loop;
  return _code;
end;
$$;

-- Ask to join the board with this code. Only the owner's yes lets anyone in, and
-- until then nothing is said about the board. Answers: in, waiting, declined, none, slow.
create or replace function public.board_ask(code text) returns json
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  _me constant uuid := whiteboard.me();
  _board text;
  _declined timestamptz;
begin
  if (select count(*) from whiteboard.misses where person = _me and at > now() - interval '10 minutes') >= 20 then
    return json_build_object('state', 'slow');
  end if;
  select b.id into _board from whiteboard.boards b where b.code = upper(board_ask.code) and b.gone is null for share;
  if _board is null then
    delete from whiteboard.misses where at < now() - interval '1 hour';
    insert into whiteboard.misses (person) values (_me);
    return json_build_object('state', 'none');
  end if;
  if exists (select from whiteboard.members where board = _board and person = _me) then
    return json_build_object('state', 'in', 'id', _board);
  end if;
  -- After a no, they can ask again the next day.
  insert into whiteboard.requests as r (board, person) values (_board, _me)
  on conflict (board, person) do update set at = now(), declined = null
    where r.declined < now() - interval '1 day';
  select declined into _declined from whiteboard.requests where board = _board and person = _me;
  return json_build_object('state', case when _declined is null then 'waiting' else 'declined' end);
end;
$$;

-- Never mind.
create or replace function public.board_unask(code text) returns void
language sql security definer set search_path = ''
as $$
  delete from whiteboard.requests r using whiteboard.boards b
  where b.id = r.board and b.code = upper(board_unask.code) and r.person = whiteboard.me() and r.declined is null;
$$;

-- Who is on a board, and for its owner also who would like to be.
create or replace function public.board_people(board text) returns json
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare _role constant text := whiteboard.role_on(board_people.board);
begin
  return json_build_object(
    'role', _role,
    'members', (select json_agg(json_build_object('person', m.person, 'email', u.email, 'role', m.role, 'me', m.person = auth.uid()) order by m.role desc, m.since)
      from whiteboard.members m join auth.users u on u.id = m.person where m.board = board_people.board),
    'wanting', (select coalesce(json_agg(json_build_object('person', r.person, 'email', u.email) order by r.at), '[]')
      from whiteboard.requests r join auth.users u on u.id = r.person
      where r.board = board_people.board and r.declined is null and _role = 'owner')
  );
end;
$$;

-- The owner's answer to someone who asked.
create or replace function public.board_answer(board text, person uuid, yes boolean) returns void
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  perform whiteboard.must_own(board_answer.board);
  if yes then
    -- Only someone who asked can be let in.
    delete from whiteboard.requests r where r.board = board_answer.board and r.person = board_answer.person;
    if found then
      insert into whiteboard.members (board, person, role) values (board_answer.board, board_answer.person, 'co-owner')
      on conflict do nothing;
    end if;
  else
    update whiteboard.requests r set declined = now() where r.board = board_answer.board and r.person = board_answer.person;
  end if;
end;
$$;

-- The owner takes someone off a board, or a co-owner leaves it. Live strokes then
-- move to a new room, so whoever has gone stops getting them at once.
create or replace function public.board_remove(board text, person uuid default null) returns void
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare _who constant uuid := coalesce(board_remove.person, whiteboard.me());
begin
  if _who <> whiteboard.me() then perform whiteboard.must_own(board_remove.board);
  else perform whiteboard.role_on(board_remove.board);
  end if;
  delete from whiteboard.members m where m.board = board_remove.board and m.person = _who and m.role <> 'owner';
  if found then
    update whiteboard.boards b set room = replace(gen_random_uuid()::text, '-', '') where b.id = board_remove.board;
  end if;
end;
$$;

-- The owner moves a board to Trash for everyone, or puts it back.
create or replace function public.board_delete(board text, undo boolean default false) returns void
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  -- A purge may already be removing the owner. Wait for it before checking membership.
  perform 1 from whiteboard.boards b join whiteboard.members m on m.board = b.id
    where b.id = board_delete.board and m.person = whiteboard.me() and m.role = 'owner' for update of b;
  if not found then raise sqlstate 'PT403' using message = 'only the owner can do that'; end if;
  update whiteboard.boards b set
    gone = case when undo then null else now() end,
    room = replace(gen_random_uuid()::text, '-', '')
  where b.id = board_delete.board and (b.gone is not null) = undo
    and exists (select from whiteboard.members m
      where m.board = b.id and m.person = whiteboard.me() and m.role = 'owner');
  if not found then raise sqlstate 'PT403' using message = 'not yours or already changed'; end if;
end;
$$;

-- Confirmed deletion. Keep the id reserved so an old offline copy cannot recreate it.
-- Lock the row before removing anything, so a concurrent restore cannot lose work.
create or replace function public.board_purge(board text, trashed_at timestamptz) returns void
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
begin
  update whiteboard.boards b set settings = '{}', preview = null, code = null, n = 0, size = 0
  where b.id = board_purge.board and b.gone = trashed_at
    and exists (select from whiteboard.members m
      where m.board = b.id and m.person = whiteboard.me() and m.role = 'owner');
  if not found then raise sqlstate 'PT403' using message = 'not yours or no longer in Trash'; end if;
  delete from whiteboard.strokes s where s.board = board_purge.board;
  delete from whiteboard.requests r where r.board = board_purge.board;
  delete from whiteboard.members m where m.board = board_purge.board;
end;
$$;

/* ---------- upkeep ---------- */

-- Keep the free database awake. Only the owner can empty a board from Trash.
create or replace function public.board_awake() returns void
language sql security definer set search_path = ''
as $$
  delete from whiteboard.misses where at < now() - interval '1 hour';
$$;

/* ---------- live strokes ---------- */

-- May this person use the room where a board's live strokes are passed around?
create or replace function public.board_room(topic text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select from whiteboard.boards b join whiteboard.members m on m.board = b.id
    where b.id = split_part(topic, ':', 2) and topic = 'board:' || b.id || ':' || b.room
      and b.gone is null and m.person = auth.uid()
  );
$$;

do $$
begin
  -- Supabase has this on already, and only lets its own role change it.
  if not (select relrowsecurity from pg_class where oid = 'realtime.messages'::regclass) then
    alter table realtime.messages enable row level security;
  end if;
end $$;
drop policy if exists "board members listen" on realtime.messages;
create policy "board members listen" on realtime.messages for select to authenticated
  using (public.board_room((select realtime.topic())));
drop policy if exists "board members speak" on realtime.messages;
create policy "board members speak" on realtime.messages for insert to authenticated
  with check (public.board_room((select realtime.topic())));

/* ---------- who may call what ---------- */

do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'public' and p.proname like 'board\_%'
  loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end;
$$;
grant execute on function public.board_awake() to anon;
notify pgrst, 'reload schema';
