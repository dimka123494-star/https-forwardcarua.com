-- CMR без реєстрації: замовлення з форми /cmr-nakladna, оплата карткою (Edge Function cmr-order), документ на /cmr?t=<token>
create table if not exists public.cmr_orders (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  token text not null unique,
  email text not null,
  number text,
  data jsonb not null,
  amount numeric not null,
  status text not null default 'pending',
  order_reference text not null unique,
  paid_at timestamptz,
  emailed_at timestamptz,
  edits integer not null default 0,
  raw jsonb
);
create index if not exists cmr_orders_email_idx on public.cmr_orders (email, created_at desc);
alter table public.cmr_orders enable row level security;
revoke all on public.cmr_orders from anon, authenticated;
grant select on public.cmr_orders to authenticated;
create policy "cmr orders admin read" on public.cmr_orders for select using (is_admin());
