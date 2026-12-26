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
    return json({ ok: true, no: id.slice(0, 8).toUpperCase() });
  } catch (e) {
    console.error(e);
    if (saved.length) await db.storage.from("owner-reports").remove(saved).catch(() => {});
    return json({ error: "server_error" }, 500);
  }
});

// номер двигуна латиницею: люди часто набирають його з української розкладки
function toLat(s: string) { return [...s].map((c) => { const i = CYR.indexOf(c); return i < 0 ? c : LAT[i]; }).join(""); }

