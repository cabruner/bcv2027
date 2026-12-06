-- Bruner Carnivale Venice 2027 — Supabase schema
-- Run this in the Supabase SQL Editor (Dashboard → SQL → New query).

-- ---------------------------------------------------------------------------
-- Whitelist (server-side only; never exposed as a table to the client)
-- ---------------------------------------------------------------------------
create table if not exists public.allowed_emails (
  email text primary key,
  note text,
  created_at timestamptz not null default now()
);

alter table public.allowed_emails enable row level security;

-- No SELECT/INSERT/UPDATE/DELETE policies for anon/authenticated.
-- Only the service role (dashboard / SQL) can manage rows directly.
-- Clients may only call is_email_allowed() below.

-- ---------------------------------------------------------------------------
-- Public RPC: returns true/false for one email (does not leak the full list)
-- ---------------------------------------------------------------------------
create or replace function public.is_email_allowed(check_email text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.allowed_emails
    where lower(email) = lower(trim(check_email))
  );
$$;

revoke all on function public.is_email_allowed(text) from public;
grant execute on function public.is_email_allowed(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Hard block: auth signups only for whitelisted emails
-- ---------------------------------------------------------------------------
create or replace function public.enforce_email_whitelist()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.email is null
     or not exists (
       select 1
       from public.allowed_emails
       where lower(email) = lower(new.email)
     )
  then
    raise exception 'Email is not on the guest list';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_enforce_email_whitelist on auth.users;
create trigger trg_enforce_email_whitelist
  before insert on auth.users
  for each row
  execute function public.enforce_email_whitelist();

-- ---------------------------------------------------------------------------
-- Initial guest list (add more later with INSERT)
-- ---------------------------------------------------------------------------
insert into public.allowed_emails (email, note) values
  ('aileenpb@gmail.com', 'initial'),
  ('christian.a.bruner@gmail.com', 'initial'),
  ('claudia@theweddinglibrary.com', 'initial')
on conflict (email) do nothing;

-- ---------------------------------------------------------------------------
-- Add a guest later (example):
--   insert into public.allowed_emails (email, note)
--   values ('friend@example.com', 'wave 2');
-- ---------------------------------------------------------------------------

-- RSVP + host management (also in rsvp.sql for existing projects).
-- Paste supabase/rsvp.sql into the SQL Editor if this project was already
-- created from an earlier schema.sql.

alter table public.allowed_emails
  add column if not exists is_host boolean not null default false;

update public.allowed_emails
set is_host = true
where lower(email) in (
  'aileenpb@gmail.com',
  'christian.a.bruner@gmail.com',
  'claudia@theweddinglibrary.com'
);

-- Clients never read or write the whitelist directly.
alter table public.allowed_emails enable row level security;
revoke all on table public.allowed_emails from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- One RSVP per invited email. Guests never read this table directly.
-- ---------------------------------------------------------------------------
create table if not exists public.rsvps (
  email text primary key references public.allowed_emails (email) on delete cascade,
  status text not null check (status in ('yes', 'no', 'maybe')),
  updated_at timestamptz not null default now()
);

alter table public.rsvps enable row level security;

revoke all on table public.rsvps from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Guest: read own RSVP
-- ---------------------------------------------------------------------------
create or replace function public.get_my_rsvp()
returns table (status text, updated_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select r.status, r.updated_at
  from public.rsvps r
  where lower(r.email) = lower(trim(coalesce(auth.jwt() ->> 'email', '')));
$$;

revoke all on function public.get_my_rsvp() from public, anon;
grant execute on function public.get_my_rsvp() to authenticated;

-- ---------------------------------------------------------------------------
-- Guest: set or change own RSVP (yes / no / maybe)
-- ---------------------------------------------------------------------------
create or replace function public.set_my_rsvp(new_status text)
returns table (status text, updated_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  guest_email text;
  normalized text;
begin
  normalized := lower(trim(new_status));
  if normalized not in ('yes', 'no', 'maybe') then
    raise exception 'Invalid RSVP';
  end if;

  select a.email
    into guest_email
  from public.allowed_emails a
  where lower(a.email) = lower(trim(coalesce(auth.jwt() ->> 'email', '')));

  if guest_email is null then
    raise exception 'Email is not on the guest list';
  end if;

  insert into public.rsvps (email, status, updated_at)
  values (guest_email, normalized, now())
  on conflict (email) do update
    set status = excluded.status,
        updated_at = now();

  return query
  select r.status, r.updated_at
  from public.rsvps r
  where r.email = guest_email;
end;
$$;

revoke all on function public.set_my_rsvp(text) from public, anon;
grant execute on function public.set_my_rsvp(text) to authenticated;

-- ---------------------------------------------------------------------------
-- Host check (does not leak the guest list)
-- ---------------------------------------------------------------------------
create or replace function public.i_am_host()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.allowed_emails a
    where lower(a.email) = lower(trim(coalesce(auth.jwt() ->> 'email', '')))
      and a.is_host
  );
$$;

revoke all on function public.i_am_host() from public, anon;
grant execute on function public.i_am_host() to authenticated;

-- ---------------------------------------------------------------------------
-- Companions without their own email appear only in the host report.
-- ---------------------------------------------------------------------------
create table if not exists public.guest_companions (
  guest_email text primary key references public.allowed_emails (email) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  status text check (status in ('yes', 'no', 'maybe')),
  updated_at timestamptz not null default now()
);

alter table public.guest_companions enable row level security;
revoke all on table public.guest_companions from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Host: add an invited guest (name is stored in allowed_emails.note)
-- ---------------------------------------------------------------------------
create or replace function public.host_add_guest(
  new_email text,
  new_name text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_email text;
  clean_name text;
begin
  if not public.i_am_host() then
    raise exception 'Not authorized';
  end if;

  normalized_email := lower(trim(coalesce(new_email, '')));
  clean_name := trim(coalesce(new_name, ''));

  if normalized_email = ''
     or normalized_email ~ '[[:space:]]'
     or normalized_email !~ '^[^@]+@[^@]+\.[^@]+$' then
    raise exception 'Invalid email';
  end if;
  if clean_name = '' then
    raise exception 'Name is required';
  end if;
  if exists (
    select 1 from public.allowed_emails a
    where lower(a.email) = normalized_email
  ) then
    raise exception 'Email already on the guest list';
  end if;

  insert into public.allowed_emails (email, note)
  values (normalized_email, clean_name);
end;
$$;

revoke all on function public.host_add_guest(text, text) from public, anon;
grant execute on function public.host_add_guest(text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Host: update a guest name and/or email. Child rows move with the email.
-- ---------------------------------------------------------------------------
create or replace function public.host_update_guest(
  original_email text,
  new_email text,
  new_name text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_original text;
  normalized_email text;
  clean_name text;
  caller_email text;
  target public.allowed_emails%rowtype;
begin
  if not public.i_am_host() then
    raise exception 'Not authorized';
  end if;

  normalized_original := lower(trim(coalesce(original_email, '')));
  normalized_email := lower(trim(coalesce(new_email, '')));
  clean_name := trim(coalesce(new_name, ''));
  caller_email := lower(trim(coalesce(auth.jwt() ->> 'email', '')));

  if normalized_original = ''
     or normalized_original ~ '[[:space:]]'
     or normalized_original !~ '^[^@]+@[^@]+\.[^@]+$' then
    raise exception 'Invalid email';
  end if;
  if normalized_email = ''
     or normalized_email ~ '[[:space:]]'
     or normalized_email !~ '^[^@]+@[^@]+\.[^@]+$' then
    raise exception 'Invalid email';
  end if;
  if clean_name = '' then
    raise exception 'Name is required';
  end if;

  select * into target
  from public.allowed_emails a
  where lower(a.email) = normalized_original;

  if not found then
    raise exception 'Guest not found';
  end if;

  -- The calling host may edit their name but never their own email,
  -- including a case-only change.
  if lower(target.email) = caller_email
     and trim(coalesce(new_email, '')) <> target.email then
    raise exception 'Cannot change your own email';
  end if;

  if normalized_email <> lower(target.email)
     and exists (
       select 1 from public.allowed_emails a
       where lower(a.email) = normalized_email
     ) then
    raise exception 'Email already on the guest list';
  end if;

  if normalized_email = lower(target.email) then
    update public.allowed_emails
    set note = clean_name
    where email = target.email;
    return;
  end if;

  -- FK-safe email move: new parent, move children, remove old parent.
  insert into public.allowed_emails (email, note, is_host, created_at)
  values (normalized_email, clean_name, target.is_host, target.created_at);

  update public.rsvps
  set email = normalized_email
  where email = target.email;

  update public.guest_companions
  set guest_email = normalized_email
  where guest_email = target.email;

  delete from public.allowed_emails
  where email = target.email;
end;
$$;

revoke all on function public.host_update_guest(text, text, text) from public, anon;
grant execute on function public.host_update_guest(text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Host: remove a non-host guest. Host rows are protected.
-- ---------------------------------------------------------------------------
create or replace function public.host_remove_guest(target_email text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_email text;
  target public.allowed_emails%rowtype;
begin
  if not public.i_am_host() then
    raise exception 'Not authorized';
  end if;

  normalized_email := lower(trim(coalesce(target_email, '')));
  if normalized_email = ''
     or normalized_email ~ '[[:space:]]'
     or normalized_email !~ '^[^@]+@[^@]+\.[^@]+$' then
    raise exception 'Invalid email';
  end if;

  select * into target
  from public.allowed_emails a
  where lower(a.email) = normalized_email;

  if not found then
    raise exception 'Guest not found';
  end if;
  if target.is_host then
    raise exception 'Cannot remove a host';
  end if;

  delete from public.allowed_emails
  where email = target.email;
end;
$$;

revoke all on function public.host_remove_guest(text) from public, anon;
grant execute on function public.host_remove_guest(text) to authenticated;

-- ---------------------------------------------------------------------------
-- Host: set or clear a guest/companion RSVP.
-- new_status null (or blank) clears the response.
-- ---------------------------------------------------------------------------
create or replace function public.host_set_rsvp(
  target_email text,
  new_status text,
  is_companion boolean default false
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_email text;
  normalized_status text;
  guest public.allowed_emails%rowtype;
  companion public.guest_companions%rowtype;
begin
  if not public.i_am_host() then
    raise exception 'Not authorized';
  end if;

  normalized_email := lower(trim(coalesce(target_email, '')));
  normalized_status := nullif(lower(trim(coalesce(new_status, ''))), '');

  if normalized_email = ''
     or normalized_email ~ '[[:space:]]'
     or normalized_email !~ '^[^@]+@[^@]+\.[^@]+$' then
    raise exception 'Invalid email';
  end if;
  if normalized_status is not null
     and normalized_status not in ('yes', 'no', 'maybe') then
    raise exception 'Invalid RSVP';
  end if;

  if coalesce(is_companion, false) then
    select * into companion
    from public.guest_companions c
    where lower(c.guest_email) = normalized_email;

    if not found then
      raise exception 'Companion not found';
    end if;

    update public.guest_companions
    set status = normalized_status,
        updated_at = now()
    where guest_email = companion.guest_email;
    return;
  end if;

  select * into guest
  from public.allowed_emails a
  where lower(a.email) = normalized_email;

  if not found then
    raise exception 'Guest not found';
  end if;

  if normalized_status is null then
    delete from public.rsvps
    where email = guest.email;
    return;
  end if;

  insert into public.rsvps (email, status, updated_at)
  values (guest.email, normalized_status, now())
  on conflict (email) do update
    set status = excluded.status,
        updated_at = now();
end;
$$;

revoke all on function public.host_set_rsvp(text, text, boolean) from public, anon;
grant execute on function public.host_set_rsvp(text, text, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- Host: add or update the companion attached to an invited guest.
-- ---------------------------------------------------------------------------
create or replace function public.host_upsert_companion(
  parent_email text,
  companion_name text,
  new_status text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_email text;
  normalized_status text;
  clean_name text;
  parent public.allowed_emails%rowtype;
begin
  if not public.i_am_host() then
    raise exception 'Not authorized';
  end if;

  normalized_email := lower(trim(coalesce(parent_email, '')));
  normalized_status := nullif(lower(trim(coalesce(new_status, ''))), '');
  clean_name := trim(coalesce(companion_name, ''));

  if normalized_email = ''
     or normalized_email ~ '[[:space:]]'
     or normalized_email !~ '^[^@]+@[^@]+\.[^@]+$' then
    raise exception 'Invalid email';
  end if;
  if clean_name = '' then
    raise exception 'Name is required';
  end if;
  if normalized_status is not null
     and normalized_status not in ('yes', 'no', 'maybe') then
    raise exception 'Invalid RSVP';
  end if;

  select * into parent
  from public.allowed_emails a
  where lower(a.email) = normalized_email;

  if not found then
    raise exception 'Guest not found';
  end if;

  insert into public.guest_companions (guest_email, name, status, updated_at)
  values (parent.email, clean_name, normalized_status, now())
  on conflict (guest_email) do update
    set name = excluded.name,
        status = excluded.status,
        updated_at = now();
end;
$$;

revoke all on function public.host_upsert_companion(text, text, text) from public, anon;
grant execute on function public.host_upsert_companion(text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Host: remove a companion row.
-- ---------------------------------------------------------------------------
create or replace function public.host_remove_companion(parent_email text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_email text;
begin
  if not public.i_am_host() then
    raise exception 'Not authorized';
  end if;

  normalized_email := lower(trim(coalesce(parent_email, '')));
  if normalized_email = ''
     or normalized_email ~ '[[:space:]]'
     or normalized_email !~ '^[^@]+@[^@]+\.[^@]+$' then
    raise exception 'Invalid email';
  end if;

  delete from public.guest_companions
  where lower(guest_email) = normalized_email;
end;
$$;

revoke all on function public.host_remove_companion(text) from public, anon;
grant execute on function public.host_remove_companion(text) to authenticated;

-- ---------------------------------------------------------------------------
-- Host: atomically promote a companion to an invited guest.
-- ---------------------------------------------------------------------------
create or replace function public.host_promote_companion(
  parent_email text,
  new_email text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_parent text;
  normalized_email text;
  companion public.guest_companions%rowtype;
begin
  if not public.i_am_host() then
    raise exception 'Not authorized';
  end if;

  normalized_parent := lower(trim(coalesce(parent_email, '')));
  normalized_email := lower(trim(coalesce(new_email, '')));

  if normalized_parent = ''
     or normalized_parent ~ '[[:space:]]'
     or normalized_parent !~ '^[^@]+@[^@]+\.[^@]+$' then
    raise exception 'Invalid email';
  end if;
  if normalized_email = ''
     or normalized_email ~ '[[:space:]]'
     or normalized_email !~ '^[^@]+@[^@]+\.[^@]+$' then
    raise exception 'Invalid email';
  end if;

  select * into companion
  from public.guest_companions c
  where lower(c.guest_email) = normalized_parent;

  if not found then
    raise exception 'Companion not found';
  end if;

  if exists (
    select 1 from public.allowed_emails a
    where lower(a.email) = normalized_email
  ) then
    raise exception 'Email already on the guest list';
  end if;

  insert into public.allowed_emails (email, note)
  values (normalized_email, companion.name);

  if companion.status is not null then
    insert into public.rsvps (email, status, updated_at)
    values (normalized_email, companion.status, coalesce(companion.updated_at, now()))
    on conflict (email) do update
      set status = excluded.status,
          updated_at = excluded.updated_at;
  end if;

  delete from public.guest_companions
  where guest_email = companion.guest_email;
end;
$$;

revoke all on function public.host_promote_companion(text, text) from public, anon;
grant execute on function public.host_promote_companion(text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Host report: invited guests and companions, including unanswered RSVPs.
-- Drop first because the return type gains companion_of and is_host.
-- ---------------------------------------------------------------------------
drop function if exists public.guest_rsvp_report();

create or replace function public.guest_rsvp_report()
returns table (
  email text,
  name text,
  rsvp text,
  rsvp_updated_at timestamptz,
  has_account boolean,
  companion_of text,
  is_host boolean
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.i_am_host() then
    raise exception 'Not authorized';
  end if;

  return query
  with attendees as (
    select
      a.email,
      a.note as name,
      r.status as rsvp,
      r.updated_at as rsvp_updated_at,
      exists (
        select 1
        from auth.users u
        where lower(u.email) = lower(a.email)
      ) as has_account,
      null::text as companion_of,
      a.is_host as is_host
    from public.allowed_emails a
    left join public.rsvps r on lower(r.email) = lower(a.email)
    union all
    select
      null::text,
      c.name,
      c.status,
      c.updated_at,
      false,
      c.guest_email,
      false
    from public.guest_companions c
  )
  select t.email, t.name, t.rsvp, t.rsvp_updated_at, t.has_account, t.companion_of, t.is_host
  from attendees t
  order by
    case t.rsvp
      when 'yes' then 1
      when 'maybe' then 2
      when 'no' then 3
      else 4
    end,
    coalesce(t.name, t.email);
end;
$$;

revoke all on function public.guest_rsvp_report() from public, anon;
grant execute on function public.guest_rsvp_report() to authenticated;

-- Optional dashboard query (SQL Editor, service role — not for the website):
--   with attendees as (
--     select r.status from public.allowed_emails a
--     left join public.rsvps r on lower(r.email) = lower(a.email)
--     union all
--     select status from public.guest_companions
--   )
--   select coalesce(status, 'no reply') as rsvp, count(*) as guests
--   from attendees
--   group by 1
--   order by 1;
