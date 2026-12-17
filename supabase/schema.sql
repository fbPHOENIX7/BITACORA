-- BITÁCORA · Esquema inicial para Supabase
-- Ejecutar completo en Supabase > SQL Editor > New query.
-- Los registros y archivos quedan separados por usuario y protegidos por RLS.

create extension if not exists pgcrypto;

create table if not exists public.entries (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  date date not null,
  type text not null check (type in ('actividad','objetivo','interrupcion','nota')),
  title text not null check (char_length(title) between 1 and 140),
  description text not null default '',
  start_time text,
  end_time text,
  project text not null default '',
  result text not null default '',
  status text not null default 'en_curso' check (status in ('pendiente','en_curso','completada','bloqueada')),
  priority text not null default 'media' check (priority in ('baja','media','alta','urgente')),
  impact text,
  next_step text not null default '',
  link text not null default '',
  attachments jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint entries_start_time_format check (start_time is null or start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  constraint entries_end_time_format check (end_time is null or end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
);

create index if not exists entries_user_date_idx on public.entries (user_id, date desc);
create index if not exists entries_user_project_idx on public.entries (user_id, project);

alter table public.entries enable row level security;

drop policy if exists "Users can read their own entries" on public.entries;
create policy "Users can read their own entries"
  on public.entries for select to authenticated
  using (auth.uid() = user_id and (auth.jwt() ->> 'email') = 'nicolasintegra19@gmail.com');

drop policy if exists "Users can create their own entries" on public.entries;
create policy "Users can create their own entries"
  on public.entries for insert to authenticated
  with check (auth.uid() = user_id and (auth.jwt() ->> 'email') = 'nicolasintegra19@gmail.com');

drop policy if exists "Users can update their own entries" on public.entries;
create policy "Users can update their own entries"
  on public.entries for update to authenticated
  using (auth.uid() = user_id and (auth.jwt() ->> 'email') = 'nicolasintegra19@gmail.com')
  with check (auth.uid() = user_id and (auth.jwt() ->> 'email') = 'nicolasintegra19@gmail.com');

drop policy if exists "Users can delete their own entries" on public.entries;
create policy "Users can delete their own entries"
  on public.entries for delete to authenticated
  using (auth.uid() = user_id and (auth.jwt() ->> 'email') = 'nicolasintegra19@gmail.com');

-- Bucket privado para evidencias. No se generan URLs públicas.
insert into storage.buckets (id, name, public, file_size_limit)
values ('evidence', 'evidence', false, 20971520)
on conflict (id) do update set public = false, file_size_limit = 20971520;

drop policy if exists "Users can read their own evidence" on storage.objects;
create policy "Users can read their own evidence"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'evidence'
    and (storage.foldername(name))[1] = auth.uid()::text and (auth.jwt() ->> 'email') = 'nicolasintegra19@gmail.com'
  );

drop policy if exists "Users can upload their own evidence" on storage.objects;
create policy "Users can upload their own evidence"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'evidence'
    and (storage.foldername(name))[1] = auth.uid()::text and (auth.jwt() ->> 'email') = 'nicolasintegra19@gmail.com'
  );

drop policy if exists "Users can update their own evidence" on storage.objects;
create policy "Users can update their own evidence"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'evidence'
    and (storage.foldername(name))[1] = auth.uid()::text and (auth.jwt() ->> 'email') = 'nicolasintegra19@gmail.com'
  )
  with check (
    bucket_id = 'evidence'
    and (storage.foldername(name))[1] = auth.uid()::text and (auth.jwt() ->> 'email') = 'nicolasintegra19@gmail.com'
  );

drop policy if exists "Users can delete their own evidence" on storage.objects;
create policy "Users can delete their own evidence"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'evidence'
    and (storage.foldername(name))[1] = auth.uid()::text and (auth.jwt() ->> 'email') = 'nicolasintegra19@gmail.com'
  );


-- Habilitar cambios de entries en Supabase Realtime para sincronizar dispositivos.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = 'entries'
     ) then
    execute 'alter publication supabase_realtime add table public.entries';
  end if;
end $$;

 

-- Bandeja privada donde ChatGPT deposita las actividades confirmadas.
create schema if not exists private;
create table if not exists private.chat_activity_inbox (
  id uuid primary key default gen_random_uuid(),
  activity_date date not null,
  title text not null,
  description text not null default '',
  category text not null default '',
  status text not null default 'Completada',
  source text not null default 'ChatGPT',
  created_at timestamptz not null default now()
);

-- Puente privado entre la bandeja de ChatGPT y la bitácora principal.
-- Al crear el único usuario autorizado, importa solo las actividades confirmadas.
create or replace function private.seed_chat_inbox_on_owner_signup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if lower(coalesce(new.email, '')) <> 'nicolasintegra19@gmail.com' then
    return new;
  end if;

  insert into public.entries (
    id, user_id, date, type, title, description, project,
    start_time, end_time, status, priority, impact, next_step, link,
    attachments, created_at, updated_at
  )
  select
    i.id, new.id, i.activity_date,
    case when lower(coalesce(i.status, '')) like '%pend%' then 'objetivo' else 'actividad' end,
    i.title, coalesce(i.description, ''), coalesce(i.category, ''),
    case when i.title = 'Reunión estratégica de redes sociales' then '10:30' else null end,
    case when i.title = 'Reunión estratégica de redes sociales' then '12:30' else null end,
    case
      when lower(coalesce(i.status, '')) like '%complet%' then 'completada'
      when lower(coalesce(i.status, '')) like '%pend%' then 'pendiente'
      else 'en_curso'
    end,
    case when lower(coalesce(i.status, '')) like '%pend%' then 'alta' else 'media' end,
    null, '', '', '[]'::jsonb, coalesce(i.created_at, now()), coalesce(i.created_at, now())
  from private.chat_activity_inbox i
  where i.source = 'ChatGPT - confirmado por usuario'
  on conflict (id) do nothing;

  return new;
end;
$$;

revoke all on function private.seed_chat_inbox_on_owner_signup() from public, anon, authenticated;

drop trigger if exists seed_chat_inbox_after_owner_signup on auth.users;
create trigger seed_chat_inbox_after_owner_signup
after insert on auth.users
for each row
execute function private.seed_chat_inbox_on_owner_signup();

-- Cuando ChatGPT agrega una actividad confirmada, se refleja en entries.
create or replace function private.mirror_chat_activity_to_entries()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid;
begin
  if coalesce(new.source, '') <> 'ChatGPT - confirmado por usuario' then
    return new;
  end if;

  select u.id into v_user_id
  from auth.users u
  where lower(u.email) = 'nicolasintegra19@gmail.com'
  limit 1;

  if v_user_id is null then
    return new;
  end if;

  insert into public.entries (
    id, user_id, date, type, title, description, project,
    start_time, end_time, status, priority, impact, next_step, link,
    attachments, created_at, updated_at
  )
  values (
    new.id, v_user_id, new.activity_date,
    case when lower(coalesce(new.status, '')) like '%pend%' then 'objetivo' else 'actividad' end,
    new.title, coalesce(new.description, ''), coalesce(new.category, ''),
    case when new.title = 'Reunión estratégica de redes sociales' then '10:30' else null end,
    case when new.title = 'Reunión estratégica de redes sociales' then '12:30' else null end,
    case
      when lower(coalesce(new.status, '')) like '%complet%' then 'completada'
      when lower(coalesce(new.status, '')) like '%pend%' then 'pendiente'
      else 'en_curso'
    end,
    case when lower(coalesce(new.status, '')) like '%pend%' then 'alta' else 'media' end,
    null, '', '', '[]'::jsonb, coalesce(new.created_at, now()), coalesce(new.created_at, now())
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

revoke all on function private.mirror_chat_activity_to_entries() from public, anon, authenticated;

drop trigger if exists mirror_chat_activity_to_entries on private.chat_activity_inbox;
create trigger mirror_chat_activity_to_entries
after insert or update on private.chat_activity_inbox
for each row
execute function private.mirror_chat_activity_to_entries();
