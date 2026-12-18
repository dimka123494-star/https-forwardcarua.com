// Supabase Edge Function «own-since»: для калькулятора податку з продажу авто (закон 5064-IX, правило 183 днів).
// За номером або VIN повертає дату останньої реєстрації авто на власника з відкритих даних МВС
// (ті самі шарди, що й у vehicle-check: гілка vehicles репозиторію). Дані МВС публікуються із запізненням,
// тож на сторінці це лише підказка: основне джерело — дата у свідоцтві про реєстрацію.
//  POST {q} → {found, date, op, last_date, deregistered, data_at}
// Деплой без verify_jwt: публічні відкриті дані, без персональних даних.

const RAW = "https://raw.githubusercontent.com/dimka123494-star/https-forwardcarua.com/vehicles/";
const PSH = 4096, VSH = 1024;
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
const vplates = async (vin: string): Promise<string[]> => (await gz(`v/${String(crc32(vin) % VSH).padStart(3, "0")}.json.gz`))[vin] ?? [];

// коди операцій ГСЦ МВС, як у vehicle-check: зміна власника та первинна реєстрація / ввезення
const codeSet = (s: string) => new Set(s.split(/\s+/));
const OWNER = codeSet("40 41 48 49 50 51 54 60 61 62 65 67 80 186 218 300 306 307 308 309 310 311 312 313 314 315 316 317 319 320 321 322 323 324 330 331 332");
const FIRST = codeSet("10 11 17 20 30 70 71 72 74 75 76 77 99 100 102 105 150 172 180 182 184 185 221 1000");
const isDereg = (c: string) => /^5\d\d$/.test(c) && c !== "501" && c !== "502" || /^300\d$/.test(c);
const d8 = (s: string) => /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}` : null;
const brandKey = (e: any[]) => String(e[5] || "").split(" ")[0].toUpperCase() + "|" + (e[7] ?? "");

async function events(pq: { q: string; vin: boolean }): Promise<any[][]> {
  if (pq.vin) {
    const evs: any[][] = [...await pshard("#" + pq.q)];
    const per = await Promise.all((await vplates(pq.q)).slice(0, 8).map((p) => pshard(p)));
    evs.push(...per.flat().filter((e) => e[16] === pq.q));
    return evs;
  }
  const all: any[][] = await pshard(pq.q);
  if (!all.length) return [];
  // на номері в різні роки могли бути різні авто: беремо авто з найсвіжішим записом
  all.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const last = all.at(-1)!;
  return last[16] ? all.filter((e) => e[16] === last[16] || (!e[16] && brandKey(e) === brandKey(last))) : all.filter((e) => brandKey(e) === brandKey(last));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  try {
    const p = await req.json().catch(() => ({}));
    const pq = parseQ(p.q);
    if (!pq) return json({ error: "bad_query" }, 400);
    const [meta, evs] = await Promise.all([fetch(RAW + "meta.json").then((r) => r.json()).catch(() => null), events(pq)]);
    if (!evs.length) return json({ found: false, data_at: meta?.generated ?? null });
    evs.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    const own = [...evs].reverse().find((e) => OWNER.has(String(e[1])) || FIRST.has(String(e[1])));
    const last = evs.at(-1)!;
    return json({ found: true, date: own ? d8(String(own[0])) : null, op: own ? (meta?.ops?.[own[1]] ?? null) : null,
      last_date: d8(String(last[0])), deregistered: isDereg(String(last[1])), data_at: meta?.generated ?? null });
  } catch (e) {
    console.error("own-since:", e);
    return json({ error: "server_error" }, 500);
  }
});
