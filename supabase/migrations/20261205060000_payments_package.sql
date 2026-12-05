-- What the client paid for, kept on the payment itself (asked by Andy, 2026-12-05).
-- Until now the package was only in bookings.notes ("Package: X (899 AED) | Purpose: ..."),
-- which the inspection app and the reschedule/cancel pages parse. That text stays as it is
-- until those readers move to these columns.
alter table public.payments
    add column if not exists package_label text,        -- e.g. 'Initial Inspection + Re-Check'
    add column if not exists pricing_breakdown jsonb;   -- property, rooms and how the price adds up

comment on column public.payments.package_label is 'Package bought, e.g. Initial Inspection + Re-Check. Written by the website at booking confirmation.';
comment on column public.payments.pricing_breakdown is 'Property type, rooms and price parts (base, extra rooms, re-check, total) at the time of payment.';
