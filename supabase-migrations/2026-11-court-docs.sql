-- Конструктор документів до суду (advokat-poruch.com): каталог і замовлення. Застосовано 30.11.2026.
create table if not exists court_doc_catalog (id int primary key default 1 check (id = 1), data jsonb not null, updated_at timestamptz not null default now());
alter table court_doc_catalog enable row level security;
create table if not exists court_doc_orders (
  id uuid primary key default gen_random_uuid(), created_at timestamptz not null default now(),
  token text not null unique, slug text not null, title text not null,
  tier text not null check (tier in ('basic','pro')), amount numeric not null,
  email text not null, phone text, answers jsonb not null, src text not null,
  status text not null default 'pending', -- waitlist | pending | ready (basic) | review (pro) | done | returned | declined | cancelled
  order_reference text not null unique, paid_at timestamptz, reviewed_at timestamptz,
  return_note text, returned_at timestamptz, admin_note text, raw jsonb,
  paid_mailed_at timestamptz, done_mailed_at timestamptz, returned_mailed_at timestamptz, utm jsonb);
create index if not exists court_doc_orders_status on court_doc_orders(status, created_at desc);
alter table court_doc_orders enable row level security;
create policy cdo_admin on court_doc_orders for all using (is_admin()) with check (is_admin());
-- токен для заливки каталогу: app_secrets.COURT_DOCS_UPLOAD; оплата вмикається app_secrets.COURT_DOCS_PAY = 'on'
create or replace function court_doc_notify() returns trigger language plpgsql security definer set search_path = public, extensions as $$
begin
  if new.status = 'done' and coalesce(old.status,'') <> 'done' then
    new.reviewed_at := now(); new.done_mailed_at := null;
    perform net.http_post(url := 'https://ecdfpqhbaqjqurzedunh.supabase.co/functions/v1/court-docs',
      body := jsonb_build_object('notify', new.id, 'kind', 'done'), headers := '{"Content-Type":"application/json"}'::jsonb, timeout_milliseconds := 30000);
  end if;
  return new;
end $$;
create or replace trigger court_doc_notify before update on court_doc_orders for each row execute function court_doc_notify();
