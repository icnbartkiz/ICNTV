-- ICNTV — synchronisation multi-appareils (Code Foyer).
-- À exécuter dans Supabase › SQL Editor. IDEMPOTENT : peut être relancé sans
-- risque, complète les tables existantes sans rien supprimer.
--
-- Corrige « permission denied for table households » (42501) : la clé publique
-- (rôle anon) n'avait aucun droit sur les tables.
--
-- Sécurité : l'application n'utilise que la clé publique (sb_publishable_… /
-- anon). Les lignes ne sont accessibles qu'au foyer dont le code est envoyé dans
-- l'en-tête HTTP `x-household-code`. Le Code Foyer est donc un SECRET : il donne
-- accès aux profils (+ PIN), aux playlists (identifiants Xtream / URL M3U) et à
-- l'historique.

create extension if not exists pgcrypto;

-- Code Foyer transmis par l'application (PostgREST expose les en-têtes de la requête).
create or replace function public.request_household_code()
returns text
language sql
stable
as $$
  select upper(coalesce(current_setting('request.headers', true)::json ->> 'x-household-code', ''))
$$;

-- --- Foyers : { id, sync_code, email, pin_hash, profiles, playlists, updated_at, cast_payload, shared_recommendations } ---
-- (`email` et `pin_hash` existent dans le schéma mais ne sont pas utilisés par l'app.)

create table if not exists public.households (
  id uuid primary key default gen_random_uuid(),
  sync_code text not null unique,
  email text,
  pin_hash text,
  profiles jsonb not null default '{}'::jsonb,
  playlists jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  cast_payload jsonb,
  shared_recommendations jsonb default '[]'::jsonb
);

-- Table créée auparavant : colonnes manquantes ajoutées.
alter table public.households add column if not exists id uuid default gen_random_uuid();
alter table public.households add column if not exists sync_code text;
alter table public.households add column if not exists profiles jsonb default '{}'::jsonb;
alter table public.households add column if not exists playlists jsonb default '{}'::jsonb;
alter table public.households add column if not exists email text;
alter table public.households add column if not exists pin_hash text;
alter table public.households add column if not exists updated_at timestamptz default now();
-- Cast depuis le mobile : commande de lecture lue par la TV ICNTV du foyer
-- ({ id, url, title, kind, position_seconds, sent_at, params }).
alter table public.households add column if not exists cast_payload jsonb;
-- Fiches Film / Série recommandées depuis un appareil (« Recommander au Foyer »),
-- la plus récente d'abord : [{ id, kind, title, year, tmdb_id, poster, rating, share_url, shared_at, … }].
alter table public.households add column if not exists shared_recommendations jsonb default '[]'::jsonb;
update public.households set id = gen_random_uuid() where id is null;
create unique index if not exists households_id_key on public.households (id);
create unique index if not exists households_sync_code_key on public.households (sync_code);

-- Format ICN- + 3 à 8 caractères (le générateur de l'app en produit 6).
alter table public.households drop constraint if exists households_sync_code_format;
alter table public.households add constraint households_sync_code_format
  check (sync_code ~ '^ICN-[A-Z0-9]{3,8}$') not valid;

alter table public.households enable row level security;

drop policy if exists households_select on public.households;
create policy households_select on public.households
  for select to anon, authenticated
  using (sync_code = public.request_household_code());

drop policy if exists households_insert on public.households;
create policy households_insert on public.households
  for insert to anon, authenticated
  with check (sync_code = public.request_household_code());

drop policy if exists households_update on public.households;
create policy households_update on public.households
  for update to anon, authenticated
  using (sync_code = public.request_household_code())
  with check (sync_code = public.request_household_code());

-- --- Historique de lecture (« Reprendre la lecture ») ------------------------------------

create table if not exists public.watch_history (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  profile_id text not null,
  -- Clé indépendante de l'appareil : tmdb:movie:603, tmdb:tv:1399:s01e02, title:matrix:movie…
  media_key text not null,
  media_type text,            -- 'movie' | 'series'
  title text,
  poster_url text,
  position_seconds double precision not null default 0,
  duration_seconds double precision not null default 0,
  season_number integer,
  episode_number integer,
  is_favorite boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table public.watch_history add column if not exists media_type text;
alter table public.watch_history add column if not exists title text;
alter table public.watch_history add column if not exists poster_url text;
alter table public.watch_history add column if not exists position_seconds double precision default 0;
alter table public.watch_history add column if not exists duration_seconds double precision default 0;
alter table public.watch_history add column if not exists season_number integer;
alter table public.watch_history add column if not exists episode_number integer;
alter table public.watch_history add column if not exists is_favorite boolean default false;
alter table public.watch_history add column if not exists updated_at timestamptz default now();

-- Requis par l'upsert `on_conflict=household_id,profile_id,media_key`.
create unique index if not exists watch_history_household_profile_media_key
  on public.watch_history (household_id, profile_id, media_key);
create index if not exists watch_history_updated_idx on public.watch_history (household_id, updated_at);

alter table public.watch_history enable row level security;

drop policy if exists watch_history_all on public.watch_history;
create policy watch_history_all on public.watch_history
  for all to anon, authenticated
  using (household_id::text in (select h.id::text from public.households h where h.sync_code = public.request_household_code()))
  with check (household_id::text in (select h.id::text from public.households h where h.sync_code = public.request_household_code()));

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

-- --- Droits de la clé publique (cause de l'erreur 42501) ----------------------------------

grant usage on schema public to anon, authenticated;
grant select, insert, update on public.households to anon, authenticated;
grant select, insert, update, delete on public.watch_history to anon, authenticated;
grant execute on function public.request_household_code() to anon, authenticated;

-- Rechargement du cache de schéma PostgREST (nouvelles colonnes visibles immédiatement).
notify pgrst, 'reload schema';
