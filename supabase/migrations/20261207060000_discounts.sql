-- Vantage North: coupon / discount codes for the booking checkout.
-- Additive only: a new table and a lookup function. Nothing on bookings, payments or availability changes.
-- agent_id null = a general code anyone can use; set = the agent's own code.

create table if not exists public.discounts (
  id                  uuid primary key default gen_random_uuid(),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  code                text not null check (code ~ '^[A-Za-z0-9_-]{3,32}$'),   -- what the client types; matched case-insensitively
  name                text not null,                                          -- coupon name, for the team
  discount_percentage numeric(5,2) not null check (discount_percentage > 0 and discount_percentage <= 100),
  expires_at          timestamptz,                                            -- null = never expires
  agent_id            uuid references public.agents(id) on delete restrict,  -- null = general code
  is_active           boolean not null default true                           -- switch a code off without deleting it
);

create unique index if not exists discounts_code_key on public.discounts (upper(code));
create index if not exists discounts_agent_id_idx on public.discounts (agent_id) where agent_id is not null;

drop trigger if exists trg_discounts_updated_at on public.discounts;
create trigger trg_discounts_updated_at
  before update on public.discounts
  for each row execute function public.touch_updated_at();

-- Only the team can list or manage codes. The public gets no access to the table at all.
alter table public.discounts enable row level security;
create policy "Team can read discounts"   on public.discounts for select to authenticated using (public.is_team_member((select auth.uid())));
create policy "Team can add discounts"    on public.discounts for insert to authenticated with check (public.is_team_member((select auth.uid())));
create policy "Team can change discounts" on public.discounts for update to authenticated using (public.is_team_member((select auth.uid())));
create policy "Team can delete discounts" on public.discounts for delete to authenticated using (public.is_team_member((select auth.uid())));

-- Checks one code. Returns a row only when the code exists, is active and has not expired,
-- so it can't be used to list codes. Called by the website's server (service role) only.
create or replace function public.validate_discount_code(_code text)
returns table (code text, name text, discount_percentage numeric, agent_id uuid, agent_name text)
language sql stable security definer set search_path = '' as $$
  select d.code, d.name, d.discount_percentage, d.agent_id, a.name
    from public.discounts d
    left join public.agents a on a.id = d.agent_id
   where upper(d.code) = upper(btrim(_code))
     and d.is_active
     and (d.expires_at is null or d.expires_at > now())
   limit 1;
$$;

revoke all on function public.validate_discount_code(text) from public, anon, authenticated;
grant execute on function public.validate_discount_code(text) to service_role;
