-- Кабінет iOS-застосунку НомерОК: пакети й звіти для звичайних користувачів (без профілю брокера).
alter table vehicle_credits add column if not exists user_id uuid references auth.users(id) on delete cascade;
create index if not exists vehicle_credits_user on vehicle_credits(user_id) where user_id is not null;
create index if not exists vehicle_checks_user on vehicle_checks(user_id, created_at desc);
drop policy if exists vc_own_read on vehicle_credits;
create policy vc_own_read on vehicle_credits for select using (user_id = auth.uid() or broker_id in (select id from brokers where user_id = auth.uid()));
drop policy if exists "vehicle checks own read" on vehicle_checks;
create policy "vehicle checks own read" on vehicle_checks for select using (user_id = auth.uid() or exists(select 1 from brokers b where b.id = vehicle_checks.broker_id and b.user_id = auth.uid()) or is_admin());
-- vehicle_check_charge: користувач без брокера — лише з пакета (vehicle_credits.user_id), інакше 'no_credits'.
-- (повний текст функції застосовано міграцією app_user_credits)
