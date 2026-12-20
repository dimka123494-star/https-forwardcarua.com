// Supabase Edge Function «account-delete»: видалення акаунта з iOS-застосунку НомерОК (вимога App Store 5.1.1(v)).
//  POST + JWT користувача → видаляє його перевірки, пакети й сам акаунт.
//  Акаунти з профілем брокера/перевізника (є оплати, заявки, відгуки) не видаляються автоматично → {error:"has_cabinet"}.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const SB = Deno.env.get("SUPABASE_URL")!, KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const jwt = req.headers.get("Authorization")?.replace("Bearer ", "") ?? "";
    const u = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: KEY, Authorization: `Bearer ${jwt}` } });
    const user = u.ok ? await u.json() : null;
    if (!user?.id) return json({ error: "unauthorized" }, 401);
    const id = user.id;
    const br = await (await fetch(`${SB}/rest/v1/brokers?select=id&user_id=eq.${id}&limit=1`, { headers: H })).json();
    if (Array.isArray(br) && br.length) return json({ error: "has_cabinet" }, 409);
    for (const path of [`vehicle_checks?user_id=eq.${id}&broker_id=is.null`]) {
      const r = await fetch(`${SB}/rest/v1/${path}`, { method: "DELETE", headers: H });
      if (!r.ok && r.status !== 400 && r.status !== 404) console.error("delete", path, await r.text());
    }
    const d = await fetch(`${SB}/auth/v1/admin/users/${id}`, { method: "DELETE", headers: H });
    if (!d.ok) { console.error("auth delete", await d.text()); return json({ error: "server_error" }, 500); }
    return json({ ok: true });
  } catch (e) {
    console.error(e);
    return json({ error: "server_error" }, 500);
  }
});
