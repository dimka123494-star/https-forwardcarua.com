-- Блокування російських контактів (телефон +7/8 з кодами РФ, пошта *.ru/*.su/*.рф, yandex, mail.ru тощо)
-- у заявках «це моя компанія» (registry_claims) і профілях брокерів/перевізників (brokers).
-- Казахстан (+7 6xx/7xx) не блокується.
create or replace function public.is_ru_contact(p_phone text, p_email text)
returns boolean language sql immutable as $$
  select coalesce(regexp_replace(coalesce(p_phone,''), '[^0-9+]', '', 'g') ~ '^(\+?7|8)[3489][0-9]{9}$', false)
      or coalesce(lower(trim(p_email)) ~ '\.(ru|su|рф)$'
         or lower(trim(p_email)) ~ '@(yandex\.[a-z]+|ya\.[a-z]+|mail\.ru|bk\.ru|list\.ru|inbox\.ru|internet\.ru|rambler\.[a-z]+)$', false);
$$;

create or replace function public.block_ru_contacts()
returns trigger language plpgsql as $$
begin
  if public.is_ru_contact(new.phone, new.email) then
    raise exception 'ru_blocked' using errcode = 'P0001', hint = 'Сервіс недоступний для контактів із Росії';
  end if;
  return new;
end $$;

drop trigger if exists trg_registry_claims_block_ru on public.registry_claims;
create trigger trg_registry_claims_block_ru before insert on public.registry_claims
  for each row execute function public.block_ru_contacts();

drop trigger if exists trg_brokers_block_ru on public.brokers;
create trigger trg_brokers_block_ru before insert or update of phone, email on public.brokers
  for each row execute function public.block_ru_contacts();

update public.registry_claims set status = 'rejected' where status = 'new' and public.is_ru_contact(phone, email);
