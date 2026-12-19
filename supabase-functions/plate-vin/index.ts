// Supabase Edge Function «plate-vin»: VIN для номера, коли МВС його не публікує (реєстрації до 2021 р. у відкритих даних без VIN).
//  POST {action:"get", plate}             → {vin, source} | {vin:null}   (архів AUTO.RIA, підтверджений VIN або ≥2 користувачі)
//  POST {action:"add", plate, vin, token? | check_id? + Authorization} → {ok, vin, verified, make}
// VIN звіряємо з маркою з даних МВС (розшифрування NHTSA). Якщо марка збігається і VIN додає власник оплаченого звіту
// (token), пара стає «verified» і показується всім; інакше зберігається як «user» і показується іншим після 2-го підтвердження.
// Збережений звіт (vehicle_orders.report) за token отримує VIN одразу. Деплой без verify_jwt: публічна форма з власними перевірками.

const RAW = "https://raw.githubusercontent.com/dimka123494-star/https-forwardcarua.com/vehicles/";
const PSH = 4096;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

const LAT = "ABCEHIKMOPTXY", CYR = "АВСЕНІКМОРТХУ";
const tr = (s: string, a: string, b: string) => [...s].map((c) => { const i = a.indexOf(c); return i < 0 ? c : b[i]; }).join("");
function parseQ(raw: string): { q: string; vin: boolean } | null {
  const s = String(raw ?? "").toUpperCase().replace(/[\s\-"'.]/g, "");
  if (!s) return null;
  const asVin = tr(s, CYR, LAT);
  if (/^[A-HJ-NPR-Z0-9]{17}$/.test(asVin) && /\d/.test(asVin) && /[A-Z]/.test(asVin)) return { q: asVin, vin: true };
  let p = tr(s, LAT, CYR);
  if (p.length === 8 && /^[А-ЯІЇЄ]{2}.{4}[А-ЯІЇЄA-Z]{2}$/.test(p)) p = p.slice(0, 2) + p.slice(2, 6).replace(/О/g, "0") + p.slice(6);
  if (/^[0-9А-ЯІЇЄA-Z]{4,10}$/.test(p) && /\d/.test(p)) return { q: p, vin: false };
  return null;
}

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(s: string) { let c = 0xffffffff; for (const b of new TextEncoder().encode(s)) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
async function gz(path: string): Promise<any> {
  const r = await fetch(RAW + path);
  if (!r.ok) throw new Error(`source ${path} ${r.status}`);
  return await new Response(r.body!.pipeThrough(new DecompressionStream("gzip"))).json();
}
// у файлі 2026 р. код операції злитий з назвою («315 - …»)
const fixEv = (e: any[]) => { const x = e.slice(); const c = String(x[1] ?? "").match(/^\s*(\d+)/); if (c) x[1] = c[1]; return x; };
const pshard = async (key: string) => ((await gz(`p/${String(crc32(key) % PSH).padStart(4, "0")}.json.gz`))[key] ?? []).map(fixEv);

const SB = Deno.env.get("SUPABASE_URL")!, KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };
const rest = (path: string, init: RequestInit = {}) => fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { ...H, ...(init.headers ?? {}) } });
const norm = (s: string) => String(s || "").toUpperCase().replace(/[^A-ZА-ЯІЇЄ]/g, "");
const ALIAS: Record<string, string> = { VW: "VOLKSWAGEN", MERCEDES: "MERCEDESBENZ", MB: "MERCEDESBENZ", LANDROVER: "LANDROVER", ВАЗ: "LADA" };
const sameBrand = (a: string, b: string) => { const x = ALIAS[norm(a)] ?? norm(a), y = ALIAS[norm(b)] ?? norm(b); return !!x && !!y && (x.startsWith(y.slice(0, 4)) || y.startsWith(x.slice(0, 4))); };

async function nhtsaMake(vin: string): Promise<string | null> {
  try {
    const r = await fetch(`https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${vin}?format=json`, { signal: AbortSignal.timeout(4000) });
    const m = r.ok ? (await r.json())?.Results?.[0]?.Make : null;
    return m && String(m).trim() ? String(m).trim() : null;
  } catch (_) { return null; }
}
async function lookup(plate: string) {
  const r = await rest("rpc/plate_vin_lookup", { method: "POST", body: JSON.stringify({ p_plate: plate }) });
  const d = r.ok ? await r.json() : null; const x = Array.isArray(d) ? d[0] : d;
  return x?.vin ? { vin: x.vin, source: x.source } : null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const p = await req.json().catch(() => ({}));
    const pl = parseQ(p.plate);
    if (!pl || pl.vin) return json({ error: "bad_query" }, 400);
    if (p.action === "get") return json((await lookup(pl.q)) ?? { vin: null });
    if (p.action !== "add") return json({ error: "bad_action" }, 400);

    const vn = parseQ(p.vin);
    if (!vn || !vn.vin) return json({ error: "bad_vin" }, 400);
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
    if (ip) {
      const since = new Date(Date.now() - 3600e3).toISOString();
      const c = await rest(`plate_vin_reports?select=id&ip=eq.${encodeURIComponent(ip)}&created_at=gt.${since}`, { headers: { Prefer: "count=exact", Range: "0-0" } });
      if (Number(c.headers.get("content-range")?.split("/")[1] ?? 0) >= 10) return json({ error: "too_many" }, 429);
    }
    // марка з даних МВС (останнє авто з цим номером) проти марки з VIN
    const evs = (await pshard(pl.q)).sort((a: any[], b: any[]) => String(a[0]).localeCompare(String(b[0])));
    const brand = evs.length ? String(evs.at(-1)![5] || "") : "";
    const make = await nhtsaMake(vn.q);
    if (brand && make && !sameBrand(brand, make)) return json({ error: "brand_mismatch", brand, make }, 400);
    const brandOk = !!(brand && make);

    // власник оплаченого звіту за цим номером
    let order: any = null;
    const token = String(p.token ?? "");
    if (/^[a-f0-9]{40}$/.test(token)) {
      const o = await rest(`vehicle_orders?select=id,q,status,report&token=eq.${token}&limit=1`);
      const a = o.ok ? await o.json() : [];
      if (a[0]?.status === "paid" && parseQ(a[0].q)?.q === pl.q) order = a[0];
    }
    // або перевірка з кабінету (vehicle_checks.id) того ж користувача
    let check: any = null;
    const jwt = req.headers.get("Authorization")?.replace("Bearer ", "") ?? "";
    if (!order && /^[0-9a-f-]{36}$/.test(String(p.check_id ?? "")) && jwt.split(".").length === 3) {
      const u = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: KEY, Authorization: `Bearer ${jwt}` } });
      const uid = u.ok ? (await u.json())?.id : null;
      if (uid) {
        const c = await rest(`vehicle_checks?select=id,q,report&id=eq.${p.check_id}&user_id=eq.${uid}&limit=1`);
        const a = c.ok ? await c.json() : [];
        if (a[0] && parseQ(a[0].q)?.q === pl.q) check = a[0];
      }
    }
    const verified = brandOk && !!(order || check);
    const ins = await rest("plate_vin_reports", { method: "POST", body: JSON.stringify({ plate: pl.q, vin: vn.q, ip, source: verified ? "verified" : "user" }) });
    if (!ins.ok) { console.error("insert", await ins.text()); return json({ error: "server_error" }, 500); }
    if (order?.report && !order.report.vin) {
      const rep = { ...order.report, vin: vn.q, vin_source: verified ? "verified" : "user" };
      await rest(`vehicle_orders?id=eq.${order.id}`, { method: "PATCH", body: JSON.stringify({ report: rep }) });
    }
    if (check?.report && !check.report.vin) {
      const rep = { ...check.report, vin: vn.q, vin_source: verified ? "verified" : "user" };
      await rest(`vehicle_checks?id=eq.${check.id}`, { method: "PATCH", body: JSON.stringify({ report: rep }) });
    }
    return json({ ok: true, vin: vn.q, verified, make, brand: brand || null });
  } catch (e) {
    console.error(e);
    return json({ error: "server_error" }, 500);
  }
});
