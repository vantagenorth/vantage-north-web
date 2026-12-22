-- Each agent's own commission rate, paid monthly (asked by Andy, 2026-12-22).
alter table public.partners
  add column if not exists commission_pct numeric(5,2)
  constraint partners_commission_pct_range check (commission_pct >= 0 and commission_pct <= 50);
comment on column public.partners.commission_pct is 'Agent''s commission, % of what the client paid. Paid monthly. Blank = rate not agreed yet.';
