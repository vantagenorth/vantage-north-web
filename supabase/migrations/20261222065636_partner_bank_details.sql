-- Where each agent's monthly commission is paid (asked by Andy, 2026-12-22).
alter table public.partners
  add column if not exists bank_details jsonb
  constraint partners_bank_details_object check (bank_details is null or jsonb_typeof(bank_details) = 'object');
comment on column public.partners.bank_details is 'Where commission is paid: {"account_name","bank_name","iban","swift","currency"}. Sensitive: team only.';
