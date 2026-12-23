-- Оплата заявок без реєстрації карткою (Edge Function lead-pay, сторінка /oplata?t=<token>): суму виставляє адмін
alter table public.doc_leads add column if not exists pay_token text not null unique default (replace(gen_random_uuid()::text, '-', '') || left(replace(gen_random_uuid()::text, '-', ''), 8));
alter table public.doc_leads add column if not exists amount numeric check (amount is null or (amount >= 1 and amount <= 50000));
alter table public.doc_leads add column if not exists paid_at timestamptz;
alter table public.doc_leads add column if not exists paid_amount numeric;
alter table public.doc_leads add column if not exists pay_raw jsonb;
grant update (amount) on public.doc_leads to authenticated;
