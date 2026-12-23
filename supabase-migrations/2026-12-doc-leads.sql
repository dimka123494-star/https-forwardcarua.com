-- Заявки перевізників без реєстрації (/rmpd, /sent, /perevirka-rmpd): пише Edge Function doc-lead, читає й веде лише адмін
create table if not exists public.doc_leads (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  kind text not null check (kind in ('rmpd','sent','rmpd_fix')),
  status text not null default 'new' check (status in ('new','in_progress','done','cancelled')),
  phone text not null,
  contact_via text,
  plate text not null,
  trailer text,
  route_from text,
  route_to text,
  entry_date date,
  doc_number text,
  note text,
  source text,
  ip_hash text,
  admin_note text,
  is_test boolean not null default false,
  notified_at timestamptz
);
create index if not exists doc_leads_created_idx on public.doc_leads (created_at desc);
alter table public.doc_leads enable row level security;
revoke all on public.doc_leads from anon, authenticated;
grant select on public.doc_leads to authenticated;
grant update (status, admin_note, updated_at) on public.doc_leads to authenticated;
drop policy if exists "doc leads admin read" on public.doc_leads;
create policy "doc leads admin read" on public.doc_leads for select to authenticated using (is_admin());
drop policy if exists "doc leads admin update" on public.doc_leads;
create policy "doc leads admin update" on public.doc_leads for update to authenticated using (is_admin()) with check (is_admin());
