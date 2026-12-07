-- ICNTV — synchronisation multi-appareils (Code Foyer).
-- À exécuter une fois dans Supabase › SQL Editor.
--
-- Sécurité : l'application n'utilise que la clé publique (sb_publishable_… /
-- anon). L'accès aux lignes est limité par RLS au foyer dont le code est
-- envoyé dans l'en-tête HTTP `x-household-code` : sans le code, aucune ligne
-- n'est lisible ni modifiable. Le Code Foyer est donc un SECRET : il donne
-- accès aux profils, aux playlists (identifiants Xtream / URL M3U) et aux PIN.

create extension if not exists pgcrypto;

-- Code Foyer transmis par l'application (PostgREST expose les en-têtes de la requête).
create or replace function public.request_household_code()
returns text
language sql
stable
as $$
  select upper(coalesce(current_setting('request.headers', true)::json ->> 'x-household-code', ''))
$$;

-- --- Foyers ---------------------------------------------------------------------------

create table if not exists public.households (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^ICN-[A-Z0-9]{6}$'),
  -- Profils, playlists (+ secrets), favoris et historique « récents » : document fusionné côté appareil.
  data jsonb not null default '{}'::jsonb,
  -- Verrou optimiste : chaque écriture incrémente la révision attendue.
  revision integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.households enable row level security;

drop policy if exists households_select on public.households;
create policy households_select on public.households
  for select to anon, authenticated
  using (code = public.request_household_code());

drop policy if exists households_insert on public.households;
create policy households_insert on public.households
  for insert to anon, authenticated
  with check (code = public.request_household_code());

drop policy if exists households_update on public.households;
create policy households_update on public.households
  for update to anon, authenticated
  using (code = public.request_household_code())
  with check (code = public.request_household_code());

grant select, insert, update on public.households to anon, authenticated;

-- --- Historique de lecture (« Reprendre la lecture ») ------------------------------------

create table if not exists public.watch_history (
  household_id uuid not null references public.households (id) on delete cascade,
  profile_id text not null,
  -- Clé indépendante de l'appareil : tmdb:movie:603, title:matrix:movie, title:dark:series:s01e02…
  media_key text not null,
  -- Clé locale `${playlistId}:${kind}:${itemId}` (playlists synchronisées = mêmes identifiants).
  local_key text not null,
  position_seconds double precision not null default 0,
  duration_seconds double precision not null default 0,
  finished boolean not null default false,
  meta jsonb,
  updated_at timestamptz not null default now(),
  primary key (household_id, profile_id, media_key)
);

create index if not exists watch_history_updated_idx on public.watch_history (household_id, updated_at);

alter table public.watch_history enable row level security;

drop policy if exists watch_history_all on public.watch_history;
create policy watch_history_all on public.watch_history
  for all to anon, authenticated
  using (household_id in (select id from public.households where code = public.request_household_code()))
  with check (household_id in (select id from public.households where code = public.request_household_code()));

grant select, insert, update, delete on public.watch_history to anon, authenticated;

-- Dernière écriture gagnante : un upsert plus ancien que la ligne existante est ignoré
-- (un appareil resté hors-ligne ne recule jamais la position d'un autre).
create or replace function public.watch_history_keep_latest()
returns trigger
language plpgsql
as $$
begin
  if new.updated_at < old.updated_at then
    return null;
  end if;
  return new;
end;
$$;

drop trigger if exists watch_history_keep_latest on public.watch_history;
create trigger watch_history_keep_latest
  before update on public.watch_history
  for each row execute function public.watch_history_keep_latest();
