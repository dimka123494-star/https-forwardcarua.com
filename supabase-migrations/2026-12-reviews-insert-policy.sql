-- 01.12.2026: анонімний «тестовий» відгук без брокера (SecurityAudit). Відгуки й далі йдуть на модерацію (тригер force_review_pending),
-- але тепер вставка можлива лише для існуючого брокера, з оцінкою 1–5, текстом 10–3000 символів, іменем 2–80,
-- і не можна підписатися чужим author_user_id.
alter policy reviews_anyone_insert on reviews with check (
  broker_id is not null and exists (select 1 from brokers b where b.id = broker_id)
  and rating between 1 and 5
  and char_length(coalesce(body,'')) between 10 and 3000
  and char_length(coalesce(author_name,'')) between 2 and 80
  and (author_user_id is null or author_user_id = auth.uid())
);
