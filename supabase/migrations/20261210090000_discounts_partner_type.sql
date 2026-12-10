-- Discount code types (asked by Andy, 2026-12-10).
-- Note: in the live database public.agents is a view over public.partners (partner_type = 'agent'), so agent_id points at partners(id).
--   type = 'percent'  the existing kind: discount = % off the direct price.
--   type = 'partner'  linked to an agent (agent_id). Switches the whole booking form to the partner
--                     rates (public.rates, channel = 'partner') and attaches the booking to that agent.
--                     discount is not used for these.
alter table public.discounts
    add column if not exists type text not null default 'percent',
    add column if not exists agent_id uuid references public.partners(id) on delete restrict;

alter table public.discounts drop constraint if exists discounts_type_check;
alter table public.discounts add constraint discounts_type_check check (type in ('percent', 'partner'));

alter table public.discounts drop constraint if exists discounts_partner_needs_agent;
alter table public.discounts add constraint discounts_partner_needs_agent check (type <> 'partner' or agent_id is not null);

create index if not exists discounts_agent_id_idx on public.discounts (agent_id) where agent_id is not null;

comment on column public.discounts.type is 'percent = % off the direct price (discount column). partner = partner rates for the linked agent.';
comment on column public.discounts.agent_id is 'Agent a partner code belongs to. Bookings using the code are attached to this agent.';
