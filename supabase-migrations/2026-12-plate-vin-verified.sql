-- plate-vin: VIN, доданий власником оплаченого звіту з маркою, що збігається з даними МВС (source='verified'),
-- показується всім одразу; source='user' — після підтвердження з ≥2 IP (як і раніше)
create or replace function public.plate_vin_lookup(p_plate text)
returns table (vin text, title text, source text) language sql stable security definer set search_path = public as $$
  (select a.vin, a.data->>'title', 'auto.ria' from ria_ads_archive a
    where a.plate = p_plate and a.vin is not null order by a.last_seen desc limit 1)
  union all
  (select r.vin, null, 'owner' from plate_vin_reports r where r.plate = p_plate and r.source = 'verified'
    order by r.created_at desc limit 1)
  union all
  (select r.vin, null, 'users' from plate_vin_reports r where r.plate = p_plate
    group by r.vin having count(distinct coalesce(r.ip, r.id::text)) >= 2 order by count(*) desc limit 1)
  limit 1;
$$;
revoke all on function public.plate_vin_lookup(text) from public, anon, authenticated;

-- vehicle-watch: сповіщення в iOS-застосунок НомерОК (APNs) — токен пристрою замість Telegram-чату
alter table public.vehicle_watch add column if not exists apns_token text;
create index if not exists vehicle_watch_apns on public.vehicle_watch (apns_token) where apns_token is not null;
