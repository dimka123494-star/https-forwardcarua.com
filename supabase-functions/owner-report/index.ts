// Supabase Edge Function «owner-report»: пробіг, пошкодження, номер двигуна й фото авто від власника (калькулятор на brokservisavto.com).
//  POST multipart {data: JSON {q, title, year, km, damage[], note, engine, consent}, photo: до 6 JPEG (зменшені, без EXIF)}
// Імені й телефону не приймаємо. Дані закриті: читає лише адміністратор. Деплой без verify_jwt, бо кабінет не потрібен.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const LAT = "ABCEHIKMOPTXY", CYR = "АВСЕНІКМОРТХУ";
const toCyr = (s: string) => [...s].map((c) => { const i = LAT.indexOf(c); return i < 0 ? c : CYR[i]; }).join("");
const DAMAGE = ["none", "body", "accident", "engine", "gearbox", "suspension", "airbags", "flood"];
const DMG: Record<string, string> = { none: "без пошкоджень", body: "кузов, фарба", accident: "було ДТП", airbags: "подушки безпеки", engine: "двигун", gearbox: "коробка передач", suspension: "ходова", flood: "затоплення" };
const MAX_FILE = 4 * 1024 * 1024, MAX_BODY = 20 * 1024 * 1024, MAX_PHOTOS = 6;

async function sha(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  if (Number(req.headers.get("content-length") || 0) > MAX_BODY) return json({ error: "too_big" }, 413);
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const saved: string[] = [];
  try {
    let form: FormData, d: Record<string, unknown>;
    try { form = await req.formData(); d = JSON.parse(String(form.get("data") ?? "")); } catch { return json({ error: "bad_request" }, 400); }
    if (!d || typeof d !== "object") return json({ error: "bad_request" }, 400);
    const consent = String(d.consent ?? "");
    if (!/^[\w-]{4,20}$/.test(consent)) return json({ error: "consent" }, 400);

    const q = String(d.q ?? "").toUpperCase().replace(/[\s\-"'.]/g, "");
    const vin = /^[A-HJ-NPR-Z0-9]{17}$/.test(q) ? q : null;
    const plate = vin ? null : toCyr(q);
    if (!vin && !(/^[0-9А-ЯІЇЄA-Z]{4,10}$/.test(plate!) && /\d/.test(plate!))) return json({ error: "bad_id" }, 400);
    const km = d.km;
    if (typeof km !== "number" || !Number.isInteger(km) || km < 0 || km > 3_000_000) return json({ error: "bad_km" }, 400);
    const damage = Array.isArray(d.damage) ? [...new Set(d.damage.filter((x): x is string => DAMAGE.includes(x as string)))] : [];
    const engine = toLat(String(d.engine ?? "").toUpperCase().replace(/\s/g, ""));
    if (engine && !/^[A-Z0-9*-]{4,25}$/.test(engine)) return json({ error: "bad_engine" }, 400);
    const year = Number(d.year);

    const files = form.getAll("photo");
    if (files.length > MAX_PHOTOS) return json({ error: "too_many_photos" }, 400);
    const bufs: Uint8Array[] = [];
    for (const f of files) {
      if (!(f instanceof File)) return json({ error: "bad_request" }, 400);
      if (f.size > MAX_FILE) return json({ error: "too_big" }, 413);
      const b = new Uint8Array(await f.arrayBuffer());
      if (!(b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)) return json({ error: "not_jpeg" }, 415);
      bufs.push(b);
    }

    const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim();
    const ipHash = await sha(ip + "|" + Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!.slice(-16));
    const { count, error: ce } = await db.from("vehicle_owner_reports").select("id", { count: "exact", head: true })
      .eq("ip_hash", ipHash).gt("created_at", new Date(Date.now() - 3600e3).toISOString());
    if (ce) throw ce;
    if ((count ?? 0) >= 6) return json({ error: "too_many" }, 429);

    const id = crypto.randomUUID();
    for (let i = 0; i < bufs.length; i++) {
      const path = `${new Date().toISOString().slice(0, 7)}/${id}/${i + 1}.jpg`;
      const { error } = await db.storage.from("owner-reports").upload(path, bufs[i], { contentType: "image/jpeg" });
      if (error) throw error;
      saved.push(path);
    }
    const { error } = await db.from("vehicle_owner_reports").insert({
      id, plate, vin, title: String(d.title ?? "").slice(0, 120) || null, year: Number.isInteger(year) && year >= 1900 && year <= 2100 ? year : null,
      mileage_km: km, damage, damage_note: String(d.note ?? "").trim().slice(0, 500) || null, engine_no: engine || null,
      photos: saved, consent_version: consent, ip_hash: ipHash,
    });
    if (error) throw error;
    const note = String(d.note ?? "").trim();
    // @ts-ignore EdgeRuntime є в середовищі Supabase: надсилаємо у фоні, людина на сповіщення не чекає
    EdgeRuntime.waitUntil(notify(db, [
      "🚗 <b>Нові дані від власника</b>",
      [`<b>${esc(vin ?? plate!)}</b>`, esc(String(d.title ?? "").slice(0, 120)), Number.isInteger(year) && year > 0 ? String(year) : ""].filter(Boolean).join(", "),
      `Пробіг: <b>${km.toLocaleString("uk-UA")} км</b>`,
      damage.length ? "Стан: " + damage.map((x) => DMG[x]).join(", ") : "",
      note ? "Опис: " + esc(note.slice(0, 300)) : "",
      `Фото: ${saved.length || "немає"}`,
    ].filter(Boolean).join("\n")));
    return json({ ok: true, no: id.slice(0, 8).toUpperCase() });
  } catch (e) {
    console.error(e);
    if (saved.length) await db.storage.from("owner-reports").remove(saved).catch(() => {});
    return json({ error: "server_error" }, 500);
  }
});

// номер двигуна латиницею: люди часто набирають його з української розкладки
function toLat(s: string) { return [...s].map((c) => { const i = CYR.indexOf(c); return i < 0 ? c : LAT[i]; }).join(""); }
function esc(s: string) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

// сповіщення адміністраторам, які підключили Telegram-бота; збій сповіщення не зачіпає збережений запис
// deno-lint-ignore no-explicit-any
async function notify(db: any, text: string) {
  try {
    const token = (Deno.env.get("TG_BOT_TOKEN") ?? "").trim(); if (!token) { console.error("owner-report: немає TG_BOT_TOKEN"); return; }
    const { data: adm } = await db.from("admins").select("user_id");
    const { data: subs } = await db.from("tg_subs").select("chat_id").in("user_id", (adm ?? []).map((a: { user_id: string }) => a.user_id));
    for (const s of subs ?? []) {
      const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: s.chat_id, parse_mode: "HTML", text, reply_markup: { inline_keyboard: [[{ text: "Переглянути в адмінці", url: "https://forwardcarua.com/admin#owner" }]] } }) });
      if (r.ok) console.log("owner-report: сповіщення надіслано"); else console.error("owner-report tg:", r.status, await r.text());
    }
  } catch (e) { console.error("owner-report tg:", String(e)); }
}
