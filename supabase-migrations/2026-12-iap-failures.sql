-- Журнал оплат App Store, що не пройшли перевірку (iap-verify): щоб жодна оплачена покупка не загубилась.
create table if not exists public.iap_failures (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  user_id uuid, email text, q text,
  error text not null, detail text,
  transaction_id text, product_id text, environment text,
  jws text, resolved_at timestamptz
);
create index if not exists iap_failures_tx on public.iap_failures (transaction_id);
alter table public.iap_failures enable row level security;
create policy iap_failures_admin_select on public.iap_failures for select to authenticated using (public.is_admin());
create policy iap_failures_admin_update on public.iap_failures for update to authenticated using (public.is_admin()) with check (public.is_admin());
