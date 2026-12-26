-- Дані про авто від власників (калькулятор на brokservisavto.com): пробіг, пошкодження, номер двигуна, фото.
-- Без імені й телефону. Пише лише функція owner-report, читає й модерує лише адміністратор. Публічно не показуються.
create table public.vehicle_owner_reports (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  source text not null default 'brokservisavto',
  plate text check (plate ~ '^[0-9А-ЯІЇЄA-Z]{4,10}$'),
  vin text check (vin ~ '^[A-HJ-NPR-Z0-9]{17}$'),
  title text check (length(title) <= 120),
  year int check (year between 1900 and 2100),
  mileage_km int not null check (mileage_km between 0 and 3000000),
  mileage_on date not null default ((now() at time zone 'Europe/Kyiv')::date),
  damage text[] not null default '{}',
  damage_note text check (length(damage_note) <= 500),
  engine_no text check (engine_no ~ '^[A-Z0-9*-]{4,25}$'),
  photos text[] not null default '{}',
  consent_version text not null,
  ip_hash text,
  status text not null default 'new' check (status in ('new','approved','rejected')),
  moderated_at timestamptz,
  moderated_by uuid,
  check (plate is not null or vin is not null)
);
create index on public.vehicle_owner_reports (plate);
create index on public.vehicle_owner_reports (vin);
create index on public.vehicle_owner_reports (ip_hash, created_at);
alter table public.vehicle_owner_reports enable row level security;
revoke all on public.vehicle_owner_reports from anon, authenticated;
grant select, delete, update (status, moderated_at, moderated_by) on public.vehicle_owner_reports to authenticated;
create policy "vehicle owner reports admin read" on public.vehicle_owner_reports for select to authenticated using (is_admin());
create policy "vehicle owner reports admin update" on public.vehicle_owner_reports for update to authenticated using (is_admin()) with check (is_admin());
create policy "vehicle owner reports admin delete" on public.vehicle_owner_reports for delete to authenticated using (is_admin());

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('owner-reports', 'owner-reports', false, 4194304, array['image/jpeg']) on conflict (id) do nothing;
create policy "owner reports admin read" on storage.objects for select to authenticated using (bucket_id = 'owner-reports' and is_admin());
create policy "owner reports admin delete" on storage.objects for delete to authenticated using (bucket_id = 'owner-reports' and is_admin());

-- Лише схвалений пробіг (дата, км, рік авто) за точним номером або VIN. Фото, пошкодження й номер двигуна не віддаємо.
create or replace function public.owner_mileage_public(p_ids text[])
returns table(mileage_on date, mileage_km int, year int)
language sql stable security definer set search_path to 'public' as $$
  select r.mileage_on, r.mileage_km, r.year from vehicle_owner_reports r
  where cardinality(p_ids) between 1 and 3 and r.status = 'approved' and (r.plate = any(p_ids) or r.vin = any(p_ids))
  order by r.mileage_on, r.created_at limit 20
$$;
revoke all on function public.owner_mileage_public(text[]) from public;
grant execute on function public.owner_mileage_public(text[]) to anon, authenticated;

-- Адміністратор може прибрати окреме фото із запису.
grant update (photos) on public.vehicle_owner_reports to authenticated;
