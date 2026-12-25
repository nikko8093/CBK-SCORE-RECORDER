-- CBK SCORE RECORDER: database setup for Supabase.
-- Paste this whole file into the Supabase dashboard (SQL Editor) and run it once.

-- ---------- tables ----------
create table if not exists public.songs (
  id         text primary key,
  data       jsonb not null,
  updated_at timestamptz not null default now(),
  constraint songs_has_title check (char_length(coalesce(data->>'title','')) between 1 and 200)
);

create table if not exists public.players (
  id   uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null,
  constraint players_name_length check (char_length(coalesce(data->>'name','')) between 1 and 20)
);

create table if not exists public.scores (
  user_id uuid not null references auth.users(id) on delete cascade,
  song_id text not null,
  data    jsonb not null,
  primary key (user_id, song_id)
);

-- the administrator list. Rows are added by hand in the SQL editor (see README), never from the app.
create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);

-- ---------- who is an administrator ----------
create or replace function public.is_admin() returns boolean
language sql security definer stable set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid())
$$;
revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to authenticated;

-- ---------- row level security ----------
alter table public.songs   enable row level security;
alter table public.players enable row level security;
alter table public.scores  enable row level security;
alter table public.admins  enable row level security;

-- songs: every signed-in user reads, only administrators write
drop policy if exists songs_read   on public.songs;
drop policy if exists songs_insert on public.songs;
drop policy if exists songs_update on public.songs;
drop policy if exists songs_delete on public.songs;
create policy songs_read   on public.songs for select to authenticated using (true);
create policy songs_insert on public.songs for insert to authenticated with check (public.is_admin());
create policy songs_update on public.songs for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy songs_delete on public.songs for delete to authenticated using (public.is_admin());

-- players (ranking): every signed-in user reads; each user writes only their own row; administrators can also edit and delete any row
drop policy if exists players_read   on public.players;
drop policy if exists players_insert on public.players;
drop policy if exists players_update on public.players;
drop policy if exists players_delete on public.players;
create policy players_read   on public.players for select to authenticated using (true);
create policy players_insert on public.players for insert to authenticated with check (id = auth.uid());
create policy players_update on public.players for update to authenticated using (id = auth.uid() or public.is_admin()) with check (id = auth.uid() or public.is_admin());
create policy players_delete on public.players for delete to authenticated using (public.is_admin());

-- scores: private to their owner
drop policy if exists scores_own on public.scores;
create policy scores_own on public.scores for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- admins: a user can only see whether they themselves are listed. No one can write from the app.
drop policy if exists admins_self on public.admins;
create policy admins_self on public.admins for select to authenticated using (user_id = auth.uid());

-- ---------- live updates ----------
do $$
begin
  begin alter publication supabase_realtime add table public.songs;   exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.players; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.scores;  exception when duplicate_object then null; end;
end $$;

-- ---------- make yourself the administrator (run AFTER you have signed up in the app) ----------
-- insert into public.admins (user_id) select id from auth.users where email = 'YOUR-EMAIL@example.com';
