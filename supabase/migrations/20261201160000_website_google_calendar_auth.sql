-- The booking calendar's own Google sign-in, kept apart from every other app.
--
-- Until now the website kept its Google refresh token in google_calendar_auth (row
-- 'default'). On 1 Dec 2026 the inspection app (vantage-north-app) wrote its own
-- Google sign-in into that same row, the website's token was replaced by one issued
-- to a different OAuth client, and the booking page showed "Could not load
-- availability" for about 8 hours.
--
-- This table is used ONLY by the website (api/_lib/supabase.js). Other apps must not
-- read or write it. Two locks keep it that way:
--   1. Only the service role can reach it (RLS on, no policies, anon/authenticated revoked).
--   2. A trigger rejects every insert, update and delete that does not come from the
--      website: API writes must carry the header  x-vn-app: vantage-north-web.
--      Direct SQL as postgres / supabase_admin (dashboard, migrations) still works.
--
-- Adds things only; nothing existing is changed or removed. Safe to run more than once.

create table if not exists public.website_google_calendar_auth (
  id text primary key default 'website' check (id = 'website'),
  account_email text not null,
  refresh_token text not null,
  scope text,
  updated_at timestamptz not null default now()
);

comment on table public.website_google_calendar_auth is
  'Booking calendar Google sign-in. Used ONLY by vantage-north-web. Do not read or write from any other app.';

alter table public.website_google_calendar_auth enable row level security;
revoke all on public.website_google_calendar_auth from anon, authenticated;

create or replace function public.website_google_calendar_auth_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  headers json;
begin
  -- Direct database sessions (SQL editor, migrations) are trusted.
  if current_user in ('postgres', 'supabase_admin') then
    return coalesce(new, old);
  end if;
  begin
    headers := nullif(current_setting('request.headers', true), '')::json;
  exception when others then
    headers := null;
  end;
  if headers is null or coalesce(headers ->> 'x-vn-app', '') <> 'vantage-north-web' then
    raise exception 'website_google_calendar_auth belongs to the website booking calendar; other apps must not change it'
      using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists website_google_calendar_auth_guard on public.website_google_calendar_auth;
create trigger website_google_calendar_auth_guard
  before insert or update or delete on public.website_google_calendar_auth
  for each row execute function public.website_google_calendar_auth_guard();

revoke all on function public.website_google_calendar_auth_guard() from public, anon, authenticated;

-- Start from the sign-in the website is using now (Andy reconnected it on 1 Dec 2026),
-- so the booking page keeps working the moment the new code goes live.
insert into public.website_google_calendar_auth (id, account_email, refresh_token, scope, updated_at)
select 'website', account_email, refresh_token, scope, updated_at
from public.google_calendar_auth
where id = 'default'
  and coalesce(scope, '') not like '%contacts%'
on conflict (id) do nothing;
