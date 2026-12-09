-- Bring back direct client booking (the /book flow, Ziina checkout, reschedule and cancel).
--
-- On 2026-12-07 the payment tables and the direct-checkout booking columns were copied to the
-- `archive` schema and dropped from `public`. This puts them back, with their indexes, triggers,
-- RLS and cron jobs, and copies the archived rows back in.
--
-- Only adds things: no existing table, column, row or partner-booking function is changed.
-- Safe to run more than once. The archive copies are left in place.
--
-- Not restored (the website no longer uses them): referrals, agents.referral_percentage,
-- agencies.pays_via_agency. Their data stays in `archive`.

-- 1. Booking columns used by checkout, reschedule and cancel ------------------------------------
alter table public.bookings
    add column if not exists terms_accepted boolean not null default false,
    add column if not exists terms_accepted_at timestamptz,
    add column if not exists original_scheduled_start timestamptz,
    add column if not exists reschedule_count integer not null default 0,
    add column if not exists last_rescheduled_at timestamptz,
    add column if not exists last_rescheduled_by text,
    add column if not exists non_refundable boolean not null default false,
    add column if not exists refund_status text,
    add column if not exists refund_amount_aed numeric(10, 2),
    add column if not exists ziina_refund_id text,
    add column if not exists refunded_at timestamptz;

create index if not exists idx_bookings_refund_status on public.bookings(refund_status)
    where refund_status is not null;

update public.bookings b
   set terms_accepted           = a.terms_accepted,
       terms_accepted_at        = a.terms_accepted_at,
       original_scheduled_start = a.original_scheduled_start,
       reschedule_count         = a.reschedule_count,
       last_rescheduled_at      = a.last_rescheduled_at,
       last_rescheduled_by      = a.last_rescheduled_by,
       non_refundable           = a.non_refundable,
       refund_status            = a.refund_status,
       refund_amount_aed        = a.refund_amount_aed,
       ziina_refund_id          = a.ziina_refund_id,
       refunded_at              = a.refunded_at
  from archive.bookings_direct_checkout_20261207 a
 where a.id = b.id;

-- 2. Payments (Ziina transactions) ---------------------------------------------------------------
create table if not exists public.payments (
    id uuid primary key default gen_random_uuid(),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    booking_id uuid references public.bookings(id) on delete cascade,
    client_id uuid references public.clients(id) on delete restrict,
    report_id uuid references public.reports(id) on delete set null,
    provider text not null default 'ziina',
    ziina_payment_intent_id text unique,
    amount_aed numeric(10, 2),
    amount_fils integer,
    total numeric,
    currency text not null default 'AED',
    status text not null default 'pending',
    is_test boolean not null default false,
    checkout_url text,
    paid_at timestamptz,
    raw_response jsonb,
    package_label text,
    pricing_breakdown jsonb
);

create index if not exists idx_payments_booking_id on public.payments(booking_id);
create index if not exists idx_payments_client_id on public.payments(client_id);
create index if not exists idx_payments_report_id on public.payments(report_id);
create index if not exists idx_payments_status on public.payments(status);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
    new.updated_at = now();
    return new;
end;
$$;

drop trigger if exists trg_payments_updated_at on public.payments;
create trigger trg_payments_updated_at before update on public.payments
    for each row execute function public.set_updated_at();

alter table public.payments enable row level security;
drop policy if exists "Authenticated staff full access" on public.payments;
create policy "Authenticated staff full access" on public.payments
    for all to authenticated using (true) with check (true);

insert into public.payments (
    id, created_at, updated_at, booking_id, client_id, report_id, provider, ziina_payment_intent_id,
    amount_aed, amount_fils, total, currency, status, is_test, checkout_url, paid_at, raw_response,
    package_label, pricing_breakdown
)
select id, coalesce(created_at, now()), coalesce(updated_at, now()), booking_id, client_id,
       case when exists (select 1 from public.reports r where r.id = a.report_id) then report_id end,
       coalesce(provider, 'ziina'), ziina_payment_intent_id, amount_aed, amount_fils, total,
       coalesce(currency, 'AED'), coalesce(status, 'pending'), coalesce(is_test, false), checkout_url,
       paid_at, raw_response, package_label, pricing_breakdown
  from archive.payments_20261207 a
 where not exists (select 1 from public.payments p where p.id = a.id);

-- 3. Checkout holds (15-minute slot locks while the client pays) ----------------------------------
create table if not exists public.checkout_holds (
    id uuid primary key default gen_random_uuid(),
    created_at timestamptz not null default now(),
    booking_reference text not null unique,
    ziina_payment_intent_id text unique,
    scheduled_start timestamptz not null,
    scheduled_end timestamptz not null,
    expires_at timestamptz not null,
    status text not null default 'pending',
    payload jsonb not null
);

create index if not exists idx_checkout_holds_active on public.checkout_holds(status, expires_at);
alter table public.checkout_holds enable row level security;

insert into public.checkout_holds
select * from archive.checkout_holds_20261207 a
 where not exists (select 1 from public.checkout_holds h where h.id = a.id);

-- 4. Payment event log (append-only) ------------------------------------------------------------
create table if not exists public.payment_events (
    id bigint generated always as identity primary key,
    created_at timestamptz not null default now(),
    source text not null,
    event text not null,
    level text not null default 'info' check (level in ('info', 'warn', 'error')),
    booking_reference text,
    ziina_payment_intent_id text,
    http_status integer,
    ziina_status text,
    message text,
    details jsonb
);

create index if not exists idx_payment_events_created_at on public.payment_events(created_at desc);
create index if not exists idx_payment_events_booking_reference on public.payment_events(booking_reference);
create index if not exists idx_payment_events_intent_id on public.payment_events(ziina_payment_intent_id);
create index if not exists idx_payment_events_level on public.payment_events(level, created_at desc);
create index if not exists idx_payment_events_event on public.payment_events(event, created_at desc);

insert into public.payment_events (
    id, created_at, source, event, level, booking_reference, ziina_payment_intent_id,
    http_status, ziina_status, message, details
)
overriding system value
select id, created_at, source, event, level, booking_reference, ziina_payment_intent_id,
       http_status, ziina_status, message, details
  from archive.payment_events_20261207 a
 where not exists (select 1 from public.payment_events e where e.id = a.id);

select setval(
    pg_get_serial_sequence('public.payment_events', 'id'),
    greatest((select coalesce(max(id), 0) from public.payment_events), 1)
);

create or replace function public.payment_events_append_only()
returns trigger
language plpgsql
as $$
begin
    if tg_op = 'UPDATE' then
        raise exception 'payment_events is append-only: updates are not allowed';
    end if;
    if tg_op = 'DELETE' and old.created_at > now() - interval '12 months' then
        raise exception 'payment_events is append-only: only rows older than 12 months can be deleted';
    end if;
    return old;
end;
$$;

drop trigger if exists trg_payment_events_append_only on public.payment_events;
create trigger trg_payment_events_append_only
    before update or delete on public.payment_events
    for each row execute function public.payment_events_append_only();

alter table public.payment_events enable row level security;
drop policy if exists "Authenticated staff read access" on public.payment_events;
create policy "Authenticated staff read access" on public.payment_events
    for select to authenticated using (true);

-- 5. Cron jobs: event retention, and the 5-minute payment health check ----------------------------
-- The health check reads CRON_SECRET from Supabase Vault (already there; must match Vercel's).
do $$
begin
    if exists (select 1 from pg_extension where extname = 'pg_cron') then
        perform cron.unschedule(jobid) from cron.job where jobname = 'payment-events-retention';
        perform cron.schedule(
            'payment-events-retention',
            '15 23 * * *',
            $job$delete from public.payment_events where created_at < now() - interval '12 months'$job$
        );
    end if;

    if exists (select 1 from pg_extension where extname = 'pg_cron')
       and exists (select 1 from pg_extension where extname = 'pg_net') then
        perform cron.unschedule(jobid) from cron.job where jobname = 'payment-health-check';
        perform cron.schedule(
            'payment-health-check',
            '*/5 * * * *',
            $job$
            select net.http_post(
                url := 'https://vantagenorth.ae/api/payment-health',
                headers := jsonb_build_object(
                    'Content-Type', 'application/json',
                    'Authorization', 'Bearer ' || (
                        select decrypted_secret from vault.decrypted_secrets
                        where name = 'CRON_SECRET' limit 1
                    )
                ),
                body := '{}'::jsonb,
                timeout_milliseconds := 30000
            );
            $job$
        );
    end if;
end $$;
