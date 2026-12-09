-- Discount code used on a booking, kept on the payment so it is easy to see who used which code
-- (asked by Andy, 2026-12-09). Codes live in Andy's public.discounts table (code, discount %, expires_at).
-- The same details are also in pricing_breakdown (discountCode, discountPercent, discountAed, subtotalAed).
-- amount_aed / total stay the amount actually charged by Ziina (after the discount).
alter table public.payments
    add column if not exists discount_code text,          -- e.g. 'EKCREW', as stored in discounts.code (upper case)
    add column if not exists discount_id bigint references public.discounts(id) on delete set null,
    add column if not exists discount_percent numeric,    -- % off at the time of booking
    add column if not exists discount_aed numeric;        -- AED taken off the full price

create index if not exists payments_discount_code_idx on public.payments (discount_code) where discount_code is not null;

comment on column public.payments.discount_code is 'Discount code used at checkout (from public.discounts). Null when no code was used.';
comment on column public.payments.discount_id is 'public.discounts.id of the code used.';
comment on column public.payments.discount_percent is 'Percent off at the time of booking.';
comment on column public.payments.discount_aed is 'AED taken off the full price; amount_aed is what was charged.';
