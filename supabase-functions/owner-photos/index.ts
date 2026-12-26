// Supabase Edge Function «owner-photos»: схвалені фото авто від власника для повного звіту на сайті.
//  POST {q, token?} + JWT → {items:[{date, photos:[тимчасові посилання на 1 годину]}]}
// Віддаємо лише тому, хто має звіт про це авто: оплачене замовлення (token), власна перевірка в кабінеті або адміністратор.
// Номер, VIN і рік беремо зі збереженого звіту, а не із запиту. Деплой без verify_jwt: звіт за token відкривають без кабінету.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const p = await req.json().catch(() => null);
    if (!p || typeof p !== "object") return json({ error: "bad_request" }, 400);
    // deno-lint-ignore no-explicit-any
    let rep: any = null;
    const token = String(p.token ?? "");
    if (/^[a-f0-9]{40}$/.test(token)) {
      const { data, error } = await db.from("vehicle_orders").select("report").eq("token", token).eq("status", "paid").maybeSingle();
      if (error) throw error;
      rep = data?.report ?? null;
    } else {
      const jwt = req.headers.get("Authorization")?.replace("Bearer ", "") ?? "";
      const { data: { user } } = jwt.split(".").length === 3 ? await db.auth.getUser(jwt) : { data: { user: null } };
      const q = String(p.q ?? "").slice(0, 20);
      if (user && q) {
        const [{ data: adm }, { data: br }] = await Promise.all([
          db.from("admins").select("user_id").eq("user_id", user.id).maybeSingle(),
          db.from("brokers").select("id").eq("user_id", user.id)]);
        const { data: checks, error } = await db.from("vehicle_checks").select("user_id, broker_id, report").eq("q", q).order("created_at", { ascending: false }).limit(200);
        if (error) throw error;
        const mine = new Set((br ?? []).map((b) => b.id));
        rep = (checks ?? []).find((c) => adm || c.user_id === user.id || (c.broker_id && mine.has(c.broker_id)))?.report ?? null;
      }
    }
    if (!rep) return json({ error: "forbidden" }, 403);

    // старий номер авто міг перейти на інше, тож за VIN шукаємо за номером лише тоді, коли він єдиний
    const plates: string[] = rep.plates ?? [];
    const plate = rep.by === "plate" ? rep.q : plates.length === 1 ? plates[0] : null;
    const sel = () => db.from("vehicle_owner_reports").select("id, mileage_on, year, photos").eq("status", "approved");
    const found = await Promise.all([plate ? sel().eq("plate", plate) : null, rep.vin ? sel().eq("vin", rep.vin) : null].filter((x) => x !== null));
    for (const f of found) if (f.error) throw f.error;
    const year = Number(rep.vehicle?.year) || 0;
    const rows = [...new Map(found.flatMap((f) => f.data ?? []).map((r) => [r.id, r])).values()]
      .filter((r) => r.photos?.length && (!year || !r.year || r.year === year))
      .sort((a, b) => b.mileage_on.localeCompare(a.mileage_on)).slice(0, 5);
    if (!rows.length) return json({ items: [] });
    const { data: urls, error } = await db.storage.from("owner-reports").createSignedUrls(rows.flatMap((r) => r.photos), 3600);
    if (error) throw error;
    const by = new Map((urls ?? []).filter((u) => u.signedUrl && !u.error).map((u) => [u.path, u.signedUrl]));
    return json({ items: rows.map((r) => ({ date: r.mileage_on, photos: r.photos.map((x: string) => by.get(x)).filter(Boolean) })).filter((r) => r.photos.length) });
  } catch (e) {
    console.error(e);
    return json({ error: "server_error" }, 500);
  }
});
