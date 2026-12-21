// Supabase Edge Function «vehicle-check»: перевірка авто за номерним знаком або VIN
// з відкритих даних МВС (гілка vehicles репозиторію: p/NNNN.json.gz — події за номером, v/NNN.json.gz — VIN→номери,
// wanted.json.gz — реєстр розшуку). Персональних даних власників у джерелі немає — лише фізична / юридична особа.
//  POST {action:"summary", q}            → безкоштовний короткий звіт (без авторизації)
//  POST {action:"suggest", q}            → схожі номери з реєстру («Можливо, ви мали на увазі»)
//  POST {action:"full", q} + JWT         → повний звіт, списання з балансу кабінету (vehicle_check_charge)
//  POST {action:"checkout", q, email}    → замовлення (vehicle_orders) + поля форми WayForPay
//  POST від WayForPay (serviceUrl)       → позначає замовлення оплаченим
//  GET  ?return=<token>                  → 303 на https://forwardcarua.com/zvit-avto?t=<token>
//  POST {action:"report", token}         → повний звіт за оплаченим замовленням (збирається один раз) + залишок пакета
//  checkout з pack 5|10|50                → пакет звітів: перший — на цей номер, решта — залишок за токеном (vehicle_credits)
//  POST {action:"credits", credit}        → скільки звітів лишилось у картковому пакеті
//  POST {action:"redeem", credit, q}      → відкрити звіт з пакета (нове оплачене замовлення з новим токеном)
//  POST {action:"buy_pack", pack} + JWT   → купити пакет з балансу кабінету (далі «full» списує з пакета)
// Деплой без verify_jwt: функція сама перевіряє JWT там, де він потрібен.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { createHmac } from "node:crypto";

const RAW = "https://raw.githubusercontent.com/dimka123494-star/https-forwardcarua.com/vehicles/";
const PSH = 4096, VSH = 1024;
const pick = (...names: string[]) => names.map((n) => Deno.env.get(n)).find((v) => v && v.trim())?.trim() ?? "";
const MERCHANT = pick("WFP_MERCHANT", "WAYFORPAY_MERCHANT", "WAYFORPAY_MERCHANT_ACCOUNT", "WAYFORPAY_LOGIN", "WFP_MERCHANT_ACCOUNT", "MERCHANT_ACCOUNT");
const SECRET = pick("WFP_SECRET", "WAYFORPAY_SECRET", "WAYFORPAY_SECRET_KEY", "WAYFORPAY_MERCHANT_SECRET", "WFP_SECRET_KEY", "MERCHANT_SECRET_KEY");
const hmac = (s: string) => createHmac("md5", SECRET).update(s, "utf8").digest("hex");
const DOMAIN = "forwardcarua.com";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const sb = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

const REGIONS: Record<string, string> = {
  "01": "АР Крим", "05": "Вінницька обл.", "07": "Волинська обл.", "12": "Дніпропетровська обл.", "14": "Донецька обл.",
  "18": "Житомирська обл.", "21": "Закарпатська обл.", "23": "Запорізька обл.", "26": "Івано-Франківська обл.",
  "32": "Київська обл.", "35": "Кіровоградська обл.", "44": "Луганська обл.", "46": "Львівська обл.", "48": "Миколаївська обл.",
  "51": "Одеська обл.", "53": "Полтавська обл.", "56": "Рівненська обл.", "59": "Сумська обл.", "61": "Тернопільська обл.",
  "63": "Харківська обл.", "65": "Херсонська обл.", "68": "Хмельницька обл.", "71": "Черкаська обл.", "73": "Чернівецька обл.",
  "74": "Чернігівська обл.", "80": "м. Київ", "85": "м. Севастополь",
};

// ---- нормалізація запиту ----
const LAT = "ABCEHIKMOPTXY", CYR = "АВСЕНІКМОРТХУ";
const tr = (s: string, a: string, b: string) => [...s].map((c) => { const i = a.indexOf(c); return i < 0 ? c : b[i]; }).join("");
function parseQ(raw: string): { q: string; vin: boolean } | null {
  const s = String(raw ?? "").toUpperCase().replace(/[\s\-"'.]/g, "");
  if (!s) return null;
  const asVin = tr(s, CYR, LAT);
  if (/^[A-HJ-NPR-Z0-9]{17}$/.test(asVin) && /\d/.test(asVin) && /[A-Z]/.test(asVin)) return { q: asVin, vin: true };
  let p = tr(s, LAT, CYR);
  // формат АА1234ВВ: у цифровому блоці літеру О часто вводять замість нуля
  if (p.length === 8 && /^[А-ЯІЇЄ]{2}.{4}[А-ЯІЇЄA-Z]{2}$/.test(p)) p = p.slice(0, 2) + p.slice(2, 6).replace(/О/g, "0") + p.slice(6);
  // електромобілі (ВК0997ZА) і причепи (АМ2464ХF): в останній парі бувають латинські літери без кириличного двійника
  if (/^[0-9А-ЯІЇЄA-Z]{4,10}$/.test(p) && /\d/.test(p)) return { q: p, vin: false };
  return null;
}
// «Можливо, ви мали на увазі»: номер АА1234ВВ з однією нестандартною або сплутаною літерою —
// пробуємо всі 12 літер, дозволених на українських номерах, і повертаємо ті, що є в реєстрі
const PLATE_LETTERS = "АВЕІКМНОРСТХ";
async function suggest(raw: string) {
  let s = tr(String(raw ?? "").toUpperCase().replace(/[\s\-"'.]/g, ""), LAT, CYR);
  if (s.length !== 8) return [];
  s = s.slice(0, 2) + s.slice(2, 6).replace(/[ОO]/g, "0").replace(/[ІI]/g, "1").replace(/[ЗZ]/g, "3").replace(/[SЅ]/g, "5").replace(/В/g, "8") + s.slice(6);
  if (!/^\d{4}$/.test(s.slice(2, 6))) return [];
  const pos = [0, 1, 6, 7].filter((i) => !(PLATE_LETTERS + (i === 6 ? "ZV" : "")).includes(s[i]));
  const cands: string[] = [];
  if (pos.length === 0) for (const L of PLATE_LETTERS) { if (L !== s[7]) cands.push(s.slice(0, 7) + L); }   // номер є, але не знайдено — пробуємо останню літеру
  else if (pos.length === 1) for (const L of PLATE_LETTERS) cands.push(s.slice(0, pos[0]) + L + s.slice(pos[0] + 1));
  else return [];
  const out: any[] = [];
  for (const c of cands) {
    // без кешу: до 12 різних шардів за запит, тримаємо в памʼяті лише один
    const evs = ((await gz(`p/${String(crc32(c) % PSH).padStart(4, "0")}.json.gz`))[c] ?? []).map(fixEv);
    if (!evs.length) continue;
    const g = groups(evs)[0];
    const v = vehicleInfo(g.evs);
    out.push({ q: c, brand: v.brand, model: v.model, year: v.year, last: d8(g.evs.at(-1)![0]) });
    if (out.length >= 6) break;
  }
  return out.sort((a, b) => String(b.last).localeCompare(String(a.last)));
}

// ---- джерела ----
// CRC32 як у Python zlib.crc32
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(s: string) { let c = 0xffffffff; for (const b of new TextEncoder().encode(s)) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
async function gz(path: string, optional = false): Promise<any> {
  const r = await fetch(RAW + path);
  if (optional && r.status === 404) return null;
  if (!r.ok) throw new Error(`source ${path} ${r.status}`);
  return await new Response(r.body!.pipeThrough(new DecompressionStream("gzip"))).json();
}
const shardCache = new Map<string, any>();
async function pshard(key: string) {
  const p = `p/${String(crc32(key) % PSH).padStart(4, "0")}.json.gz`;
  if (!shardCache.has(p)) { if (shardCache.size > 8) shardCache.clear(); shardCache.set(p, await gz(p)); }
  return (shardCache.get(p)[key] ?? []).map(fixEv);
}
// у файлі 2026 р. код операції злитий з назвою («315 - …»), а КОАТУУ немає: код — перші цифри,
// область — з номера ТСЦ (перші дві цифри — код області, як у КОАТУУ: ТСЦ 0744 → 07, Волинська)
function fixEv(e: any[]) {
  const x = e.slice();
  const c = String(x[1] ?? "").match(/^\s*(\d+)/);
  if (c) x[1] = c[1];
  const t = String(x[4] ?? "").match(/^ТСЦ (\d{2})\d{2}$/);
  if (!x[3] && t) x[3] = t[1];
  return x;
}
async function vplates(vin: string): Promise<string[]> {
  const d = await gz(`v/${String(crc32(vin) % VSH).padStart(3, "0")}.json.gz`);
  return d[vin] ?? [];
}
let META: any = null, META_AT = 0;
async function meta() {
  if (!META || Date.now() - META_AT > 3600e3) { META = await (await fetch(RAW + "meta.json")).json(); META_AT = Date.now(); }
  return META;
}
// реєстр розшуку — шарди w/NNN.json.gz за crc32(номер|VIN) % 256; null — джерело недоступне
async function wantedFor(keys: string[]): Promise<any[] | null> {
  try {
    const out: any[] = [];
    for (const k of [...new Set(keys.filter(Boolean))]) {
      const d = await gz(`w/${String(crc32(k) % 256).padStart(3, "0")}.json.gz`);
      out.push(...(d[k] ?? []));
    }
    return out;
  } catch (_) { return null; }
}

// VIN за номером, коли МВС номер не опублікувало: оголошення AUTO.RIA або пари від користувачів (≥2 різні IP) — plate_vin_lookup
async function plateVin(plate: string): Promise<{ vin: string; title: string | null; source: string } | null> {
  const { data } = await sb().rpc("plate_vin_lookup", { p_plate: plate });
  const r = Array.isArray(data) ? data[0] : data;
  return r?.vin && /^[A-HJ-NPR-Z0-9]{17}$/.test(r.vin) ? r : null;
}

// подія: [дата, код, P|J, регіон, ТСЦ, марка, модель, рік, колір, тип, кузов, призначення, пальне, обʼєм, маса, повна, VIN]
type Ev = any[];
const brandKey = (e: Ev) => String(e[5] || "").split(" ")[0].toUpperCase() + "|" + (e[7] ?? "");
// класифікація за кодами операцій ГСЦ МВС (довідник — meta.ops)
const codeSet = (s: string) => new Set(s.split(/\s+/));
const OWNER = codeSet("40 41 48 49 50 51 54 60 61 62 65 67 80 186 218 300 306 307 308 309 310 311 312 313 314 315 316 317 319 320 321 322 323 324 330 331 332");
const IMPORT = codeSet("70 71 72 74 75 76 77 105 172 180 182 221");
// лише операції, де прямо сказано «нового ТЗ»; 99/100 — покупка в торговельній організації (автосалон, комісійний), не обовʼязково новий
const NEWCAR = codeSet("72 74 75 105 180 184 185");
const DEALER = codeSet("99 100");
// операції, з яких починається історія авто в Україні (первинна реєстрація, ввезення, новий з салону)
const FIRST = codeSet("10 11 17 20 30 70 71 72 74 75 76 77 99 100 102 105 150 172 180 182 184 185 221 1000");
const isDereg = (c: string) => /^5\d\d$/.test(c) && c !== "501" && c !== "502" || /^300\d$/.test(c);

function groups(evs: Ev[]) {
  // авто на одному номері в різні роки можуть бути різні: групуємо за VIN, а записи без VIN — за маркою й роком
  const byVin = new Map<string, Ev[]>(), loose = new Map<string, Ev[]>();
  for (const e of evs) {
    if (e[16]) (byVin.get(e[16]) ?? byVin.set(e[16], []).get(e[16])!).push(e);
    else { const k = brandKey(e); (loose.get(k) ?? loose.set(k, []).get(k)!).push(e); }
  }
  const out: { vin: string; evs: Ev[] }[] = [...byVin].map(([vin, e]) => ({ vin, evs: e }));
  for (const [k, e] of loose) {
    const g = out.find((x) => x.vin && brandKey(x.evs[0]) === k);
    if (g) g.evs.push(...e); else out.push({ vin: "", evs: e });
  }
  for (const g of out) g.evs.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return out.sort((a, b) => String(b.evs.at(-1)![0]).localeCompare(String(a.evs.at(-1)![0])));
}

async function collect(pq: { q: string; vin: boolean }): Promise<{ main: { vin: string; evs: Ev[] } | null; other: { vin: string; evs: Ev[] }[]; via: string | null }> {
  let main: { vin: string; evs: Ev[] } | null = null, other: { vin: string; evs: Ev[] }[] = [];   // via — звідки VIN, якщо номер знайдено не в МВС
  if (pq.vin) {
    const evs: Ev[] = [...await pshard("#" + pq.q)];
    const plates = (await vplates(pq.q)).slice(0, 8);
    const per = await Promise.all(plates.map((p) => pshard(p)));
    const own = per.flat().filter((e) => e[16] === pq.q);
    const bk = own[0] ? brandKey(own[0]) : null;
    evs.push(...own, ...per.flat().filter((e) => !e[16] && bk && brandKey(e) === bk));
    if (evs.length) main = { vin: pq.q, evs: dedupe(evs) };
  } else {
    const gs = groups(await pshard(pq.q));
    if (gs.length) { main = gs[0]; other = gs.slice(1); }
    else {
      // з 1.07.2026 МВС не публікує номери: шукаємо VIN за номером в архіві оголошень AUTO.RIA (ria-harvest) і беремо історію за VIN
      const pv = await plateVin(pq.q).catch(() => null);
      if (pv) {
        const r = await collect({ q: pv.vin, vin: true });
        if (r.main) return { main: r.main, other: [], via: pv.source };
      }
    }
    // той самий VIN під іншими номерами (заміна номера, перереєстрація)
    if (main?.vin) {
      const plates = (await vplates(main.vin)).filter((p) => p !== pq.q).slice(0, 8);
      const per = await Promise.all(plates.map((p) => pshard(p)));
      const bk = brandKey(main.evs[0]);
      main.evs = dedupe([...main.evs, ...await pshard("#" + main.vin), ...per.flat().filter((e) => e[16] === main!.vin || (!e[16] && brandKey(e) === bk))]);
    }
  }
  if (main) main.evs.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return { main, other, via: null as string | null };
}
const dedupe = (evs: Ev[]) => { const s = new Set<string>(); return evs.filter((e) => { const k = JSON.stringify(e); if (s.has(k)) return false; s.add(k); return true; }); };

const d8 = (s: string) => /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}` : null;
function vehicleInfo(evs: Ev[]) {
  const last = evs.at(-1)!;
  const pickLast = (i: number) => [...evs].reverse().find((e) => e[i] != null && e[i] !== "")?.[i] ?? null;
  return { brand: pickLast(5), model: pickLast(6), year: pickLast(7), color: pickLast(8), kind: pickLast(9), body: pickLast(10), purpose: pickLast(11),
    fuel: pickLast(12), capacity: pickLast(13), own_weight: pickLast(14), total_weight: pickLast(15), last_date: d8(last[0]) };
}

// ── розшифрування VIN: NHTSA vPIC (безкоштовно) + власна таблиця WMI ──
const WMI: [RegExp, string][] = [
  [/^1|^4|^5/, "США"], [/^2/, "Канада"], [/^3[A-W]/, "Мексика"], [/^J/, "Японія"], [/^K[L-R]/, "Південна Корея"], [/^L/, "Китай"],
  [/^S[A-M]/, "Велика Британія"], [/^S[U-Z]/, "Польща"], [/^T[J-P]/, "Чехія"], [/^TM|^TN/, "Чехія"], [/^T[R-V]/, "Угорщина"], [/^T[W-Z1]/, "Португалія"],
  [/^V[A-E]/, "Австрія"], [/^V[F-R]/, "Франція"], [/^V[S-W]/, "Іспанія"], [/^W/, "Німеччина"], [/^X[L-R]/, "Нідерланди"], [/^Y[A-E]/, "Бельгія"],
  [/^Y[F-K]/, "Фінляндія"], [/^Y[S-W]/, "Швеція"], [/^Y[6-9]/, "Україна"], [/^Z/, "Італія"], [/^U[U-Z]|^U[1-7]/, "Румунія"], [/^T[A-H]/, "Швейцарія"],
  [/^N[L-R]/, "Туреччина"], [/^9[A-E]/, "Бразилія"], [/^6/, "Австралія"], [/^M[A-E]/, "Індія"], [/^MM|^MP/, "Таїланд"],
];
const COUNTRY_UA: Record<string, string> = { "UNITED STATES (USA)": "США", JAPAN: "Японія", GERMANY: "Німеччина", CANADA: "Канада", MEXICO: "Мексика",
  "SOUTH KOREA": "Південна Корея", "KOREA (SOUTH)": "Південна Корея", CHINA: "Китай", FRANCE: "Франція", ITALY: "Італія", SPAIN: "Іспанія", "UNITED KINGDOM (UK)": "Велика Британія",
  SWEDEN: "Швеція", BELGIUM: "Бельгія", AUSTRIA: "Австрія", "CZECH REPUBLIC": "Чехія", CZECHIA: "Чехія", SLOVAKIA: "Словаччина", HUNGARY: "Угорщина", POLAND: "Польща",
  TURKEY: "Туреччина", INDIA: "Індія", BRAZIL: "Бразилія", NETHERLANDS: "Нідерланди", PORTUGAL: "Португалія", THAILAND: "Таїланд", FINLAND: "Фінляндія", SLOVENIA: "Словенія", ROMANIA: "Румунія" };
const YR = "ABCDEFGHJKLMNPRSTVWXY123456789";
function vinYear(vin: string, near: number | null) {
  const i = YR.indexOf(vin[9]); if (i < 0) return null;
  const c = [1980 + i, 2010 + i, 2040 + i]; const t = near || new Date().getFullYear();
  return c.reduce((a, b) => Math.abs(b - t) < Math.abs(a - t) ? b : a);
}
// контрольна цифра (9-й символ) обовʼязкова лише для авто ринку Північної Америки
function vinCheckOk(vin: string) {
  const T: Record<string, number> = { A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9, S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9 };
  const W = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];
  let sum = 0; for (let i = 0; i < 17; i++){ const ch = vin[i]; const v = /\d/.test(ch) ? +ch : T[ch]; if (v == null) return false; sum += v * W[i]; }
  const r = sum % 11; return vin[8] === (r === 10 ? "X" : String(r));
}
const nhtsaCache = new Map<string, any>();
async function nhtsa(vin: string) {
  if (nhtsaCache.has(vin)) return nhtsaCache.get(vin);
  let r: any = null;
  try {
    const res = await fetch(`https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${vin}?format=json`, { signal: AbortSignal.timeout(3500) });
    if (res.ok) r = (await res.json())?.Results?.[0] ?? null;
  } catch (_) { /* недоступно — працюємо з власною таблицею */ }
  if (nhtsaCache.size > 500) nhtsaCache.clear();
  nhtsaCache.set(vin, r); return r;
}
async function vinDecode(vin: string | null, regYear: number | null, full: boolean) {
  if (!vin || vin.length !== 17) return null;
  const n = await nhtsa(vin);
  const g = (k: string) => (n && n[k] && String(n[k]).trim()) || null;
  const wmiCountry = WMI.find(([re]) => re.test(vin))?.[1] ?? null;
  const pc = g("PlantCountry");
  const country = (pc && (COUNTRY_UA[pc.toUpperCase()] ?? pc)) || wmiCountry;
  const ok = !!n && /^0\b|^0$/.test(String(n.ErrorCode ?? "")) && !!g("Model");
  const usMarket = vinCheckOk(vin) && ok;   // повне розшифрування в базі США + правильна контрольна цифра → авто для ринку США/Канади
  // 10-й символ VIN означає модельний рік лише для авто ринку Північної Америки; у європейських VIN (Renault, Peugeot…)
  // там довільний символ — тож рік з VIN беремо, тільки якщо це авто для США/Канади або він збігається з роком у реєстрі МВС
  const vy = Number(g("ModelYear")) || vinYear(vin, regYear);
  const model_year = vy && (usMarket || !regYear || Math.abs(vy - regYear) <= 1) ? vy : null;
  const base = { country, maker: g("Manufacturer") || g("Make"), plant_city: g("PlantCity"), model_year };
  if (!full) return { ...base, market_known: usMarket };
  const hp = g("EngineHP"), l = g("DisplacementL");
  return { ...base, market: usMarket ? "Північна Америка (США / Канада)" : null, make: g("Make"), model: g("Model"), series: g("Series"), trim: g("Trim"),
    body: g("BodyClass"), engine: [l ? Number(l).toFixed(1) + " л" : null, g("EngineCylinders") ? g("EngineCylinders") + " цил." : null, g("EngineConfiguration"), g("EngineModel")].filter(Boolean).join(", ") || null,
    power_hp: hp ? Math.round(Number(hp)) : null, fuel: g("FuelTypePrimary"), electrification: g("ElectrificationLevel"), drive: g("DriveType"),
    transmission: [g("TransmissionStyle"), g("TransmissionSpeeds") ? g("TransmissionSpeeds") + " ст." : null].filter(Boolean).join(", ") || null,
    doors: g("Doors"), seats: g("Seats"), plant: g("PlantCompanyName"), wmi: vin.slice(0, 3) };
}
const NH = "https://api.nhtsa.gov";
async function nhGet(url: string) {
  const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error("nhtsa " + r.status);
  return await r.json();
}
// Канада (Transport Canada, відкриті дані без ключа): відкликання за маркою/моделлю/роком
const TC = "https://data.tc.gc.ca/v1.3/api/eng/vehicle-recall-database";
const tcRow = (r: any[]) => Object.fromEntries(r.map((f: any) => [f.Name, f.Value?.Literal ?? null]));
const mdy = (s: any) => { const m = String(s || "").match(/^(\d+)\/(\d+)\/(\d{4})/); return m ? `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : null; };
async function recallsCA(make: string, models: string[], year: number) {
  for (const model of models) {
    const d = await nhGet(`${TC}/recall/make-name/${encodeURIComponent(make.toLowerCase())}/model-name/${encodeURIComponent(model.toLowerCase())}/year-range/${year}-${year}?format=json`).catch(() => null);
    const rows = (d?.ResultSet ?? []).map(tcRow);
    if (!rows.length) continue;
    const list = rows.map((x: any) => ({ id: String(x["Recall number"] ?? ""), date: mdy(x["Recall date"]) })).filter((x: any) => x.id);
    list.sort((a: any, b: any) => String(b.date).localeCompare(String(a.date)));
    const top = list.slice(0, 12);
    await Promise.all(top.map(async (x: any) => {
      const s = await nhGet(`${TC}/recall-summary/recall-number/${x.id}?format=json`).catch(() => null);
      const f = s?.ResultSet?.[0] ? tcRow(s.ResultSet[0]) : {};
      x.component = f.SYSTEM_TYPE_ETXT ?? null; x.summary = f.COMMENT_ETXT ?? null; x.units = Number(f.UNIT_AFFECTED_NBR) || null;
    }));
    return { recalls: top, total: list.length };
  }
  return { recalls: [], total: 0 };
}
async function safetyUS(veh: any, vi: any) {
  const year = Number(vi?.model_year || veh.year) || 0;
  const make = String(vi?.make || veh.brand || "").trim(), model0 = String(vi?.model || veh.model || "").trim();
  if (!year || !make || !model0) return null;
  const key = `safety2:${make}:${model0}:${year}`.toUpperCase();
  const hit = await cacheGet(key, 30);
  if (hit !== undefined) return hit;
  const variants = [...new Set([model0, model0.replace(/\s+/g, ""), model0.split(/\s+/)[0]])];
  let out: any = null;
  try {
    for (const model of variants) {
      const q = `make=${encodeURIComponent(make)}&model=${encodeURIComponent(model)}&modelYear=${year}`;
      const [rc, cp, rt] = await Promise.all([
        nhGet(`${NH}/recalls/recallsByVehicle?${q}`).catch(() => null),
        nhGet(`${NH}/complaints/complaintsByVehicle?${q}`).catch(() => null),
        nhGet(`${NH}/SafetyRatings/modelyear/${year}/make/${encodeURIComponent(make)}/model/${encodeURIComponent(model)}`).catch(() => null)]);
      const recalls = (rc?.results ?? []).map((x: any) => ({ id: x.NHTSACampaignNumber, date: x.ReportReceivedDate ? String(x.ReportReceivedDate).slice(0, 10).split("/").reverse().join("-") : null,
        component: x.Component ?? null, summary: x.Summary ?? null, remedy: x.Remedy ?? null }));
      const cl = cp?.results ?? [];
      const complaints = cl.length ? { total: cl.length, crash: cl.filter((x: any) => x.crash).length, fire: cl.filter((x: any) => x.fire).length,
        injuries: cl.reduce((a: number, x: any) => a + (Number(x.numberOfInjuries) || 0), 0),
        top: Object.entries(cl.flatMap((x: any) => String(x.components || "").split(",").map((c) => c.trim()).filter(Boolean))
          .reduce((a: any, c: string) => (a[c] = (a[c] || 0) + 1, a), {})).sort((a: any, b: any) => b[1] - a[1]).slice(0, 3).map(([c, n]) => ({ component: c, n })) } : null;
      let rating: any = null;
      const vid = rt?.Results?.[0]?.VehicleId;
      if (vid) {
        const d = await nhGet(`${NH}/SafetyRatings/VehicleId/${vid}`).catch(() => null);
        const x = d?.Results?.[0];
        const st = (v: any) => (/^\d$/.test(String(v)) ? Number(v) : null);
        if (x && st(x.OverallRating)) rating = { overall: st(x.OverallRating), front: st(x.OverallFrontCrashRating), side: st(x.OverallSideCrashRating), rollover: st(x.RolloverRating), title: x.VehicleDescription ?? null };
      }
      if (recalls.length || complaints || rating) { out = { make, model, year, recalls: recalls.slice(0, 20), recalls_total: recalls.length, complaints, rating }; break; }
    }
    if (!out) out = { make, model: model0, year, recalls: [], recalls_total: 0, complaints: null, rating: null };
    const ca = await recallsCA(make, variants, year).catch(() => ({ recalls: [], total: 0 }));
    out.ca_recalls = ca.recalls; out.ca_total = ca.total;
    if (!out.recalls_total && !out.complaints && !out.rating && !ca.total) out.none = true;
    await cacheSet(key, out);
  } catch (e) {
    console.error("nhtsa:", String(e));
    return null;
  }
  return out;
}
// історія пробігу з оголошень (наше + архів): за датою; падіння більше ніж на 3 тис. км — ознака скручування
function mileageHistory(ria: any) {
  const ads = [ria?.ad, ...(ria?.history ?? [])].filter((a: any) => a && a.mileage_k != null && a.added);
  const pts = ads.map((a: any) => ({ date: String(a.added).slice(0, 10), km: Number(a.mileage_k), usd: a.usd ?? null, src: "AUTO.RIA" }))
    .sort((a: any, b: any) => a.date.localeCompare(b.date));
  const uniq = pts.filter((p: any, i: number) => !i || p.date !== pts[i - 1].date || p.km !== pts[i - 1].km);
  let rollback: any = null, max = -1, maxAt = "";
  for (const p of uniq) { if (max >= 0 && p.km < max - 3) rollback = rollback || { from: max, to: p.km, from_date: maxAt, to_date: p.date }; if (p.km > max) { max = p.km; maxAt = p.date; } }
  return { points: uniq, rollback };
}
// вердикт: червоний — розшук або скручений пробіг; жовтий — те, що варто перевірити; зелений — нічого з цього
function verdictOf(r: any) {
  const red: string[] = [], yellow: string[] = [];
  if (r.wanted?.found) red.push("Авто в базі розшуку МВС");
  if (r.mileage?.rollback) red.push(`Пробіг в оголошеннях зменшився: ${r.mileage.rollback.from} → ${r.mileage.rollback.to} тис. км`);
  const ads = [r.ria?.ad, ...(r.ria?.history ?? [])].filter(Boolean);
  if (ads.some((a: any) => a.cond?.dtp === "mentioned")) yellow.push("У оголошенні продавець згадує ДТП, фарбування чи кузовний ремонт");
  if (ads.some((a: any) => a.cond?.repair)) yellow.push("В оголошенні: авто потребує ремонту або не на ходу");
  if (r.deregistered) yellow.push("Авто зняте з обліку");
  if ((r.owner_changes ?? 0) >= 4) yellow.push(`Часта зміна власників: ${r.owner_changes}`);
  if ((r.history ?? []).some((h: any) => h.owner === "юридична особа")) yellow.push("Авто було на юридичній особі (компанія, лізинг, таксі тощо)");
  if (r.imported && Date.now() - new Date(r.imported).getTime() < 183 * 864e5) yellow.push("Ввезене менше ніж пів року тому — історію за кордоном перевірте окремо");
  const us = r.safety?.recalls_total ?? 0, ca = r.safety?.ca_total ?? 0;
  if (us || ca) yellow.push(`Для цієї моделі були відкличні кампанії: ${[us ? "США — " + us : "", ca ? "Канада — " + ca : ""].filter(Boolean).join(", ")}. Уточніть у дилера за VIN`);
  return { level: red.length ? "red" : yellow.length ? "yellow" : "green", reasons: [...red, ...yellow] };
}
// екологічний клас — орієнтовно, за роком випуску (у реєстрі МВС його немає)
function euroClass(fuel: string | null, year: number | null) {
  const f = String(fuel || "").toUpperCase();
  if (/ЕЛЕКТР/.test(f) && !/БЕНЗ|ДИЗ|ГАЗ/.test(f)) return "Без викидів (електро)";
  if (!year) return null;
  // норми ЄС: спершу обовʼязкові для нових моделей, через 1–2 роки — для всіх нових авто;
  // у перехідні роки клас залежить від моделі (напр. Євро-5: нові моделі з 09.2009, усі авто з 01.2011)
  const T: [number, number, number][] = [[1, 1992, 1993], [2, 1996, 1997], [3, 2000, 2001], [4, 2005, 2006], [5, 2009, 2011], [6, 2014, 2016]];
  let e = 0, mid = 0;
  for (const [k, from, all] of T) { if (year >= all) e = k; else if (year >= from) mid = k; }
  return mid > e ? `Євро-${e} або Євро-${mid}` : "Євро-" + e;
}

// ── AUTO.RIA: оголошення про продаж цього авто (фото, пробіг, ціна) — лише в повному звіті, з кешем ──
const RIA = "https://developers.ria.com/auto";
const RIA_KEY = Deno.env.get("RIA_API_KEY") ?? "";
const RIA_USER = Deno.env.get("RIA_USER_ID") ?? "";
const normPlate = (s: string) => tr(String(s || "").toUpperCase().replace(/[\s\-]/g, ""), LAT, CYR);
const normName = (s: string) => String(s || "").toUpperCase().replace(/[\s\-_.]/g, "");
async function riaGet(path: string, qs = "") {
  const r = await fetch(`${RIA}${path}${path.includes("?") ? "&" : "?"}api_key=${encodeURIComponent(RIA_KEY)}${qs ? "&" + qs : ""}`, { signal: AbortSignal.timeout(8000) });
  if (r.status === 429) throw new Error("ria_limit");
  if (!r.ok) throw new Error("ria " + r.status);
  return await r.json();
}
async function cacheGet(key: string, days: number) {
  const { data } = await sb().from("ria_cache").select("data, checked_at").eq("key", key).maybeSingle();
  return data && Date.now() - new Date(data.checked_at).getTime() < days * 864e5 ? data.data : undefined;
}
const cacheSet = (key: string, data: unknown) => sb().from("ria_cache").upsert({ key, data, checked_at: new Date().toISOString() });
async function riaMarkId(brand: string) {
  let marks = await cacheGet("marks:1", 90);
  if (!marks) { marks = await riaGet("/categories/1/marks"); await cacheSet("marks:1", marks); }
  const b = normName(brand);
  return (marks as any[]).find((m) => normName(m.name) === b)?.value ?? null;
}
async function riaModelId(markId: number, model: string) {
  let models = await cacheGet(`models:${markId}`, 90);
  if (!models) { models = await riaGet(`/categories/1/marks/${markId}/models`); await cacheSet(`models:${markId}`, models); }
  // «RX 350» у МВС ↔ «RX» на AUTO.RIA: найдовша назва моделі, з якої починається назва в реєстрі
  // спершу точний збіг, потім найдовша назва-префікс («RX 350» → «RX»), і лише тоді найкоротша довша («A6» → не «A6 Allroad», якщо є «A6»)
  const m = normName(model), L = models as any[];
  const exact = L.find((x) => normName(x.name) === m);
  if (exact) return exact.value;
  const pre = L.filter((x) => m.startsWith(normName(x.name))).sort((a, b) => b.name.length - a.name.length)[0];
  if (pre) return pre.value;
  const longer = L.filter((x) => normName(x.name).startsWith(m)).sort((a, b) => a.name.length - b.name.length)[0];
  return longer?.value ?? null;
}
async function riaParams(omni: string) {
  if (!RIA_USER) return null;
  const r = await fetch(`${RIA}/params/by/vin-code/?user_id=${encodeURIComponent(RIA_USER)}&api_key=${encodeURIComponent(RIA_KEY)}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ langId: 4, period: 365, params: { omniId: omni } }), signal: AbortSignal.timeout(8000) });
  if (!r.ok) return null;
  const d = await r.json();
  const chips = d?.chipsData?.chips ?? [];
  if (!chips.length) return null;
  const pick = (e: string) => chips.find((c: any) => c.entity === e)?.name ?? null;
  return { mileage: pick("mileage"), modification: pick("modificationId"), generation: pick("generationId"), gearbox: pick("gearBoxId"), drive: pick("driveId"),
    color: pick("colorId"), region: pick("stateId"), notice: d?.noticeData?.[0]?.noticeString ?? null, search_url: d?.chipsData?.link?.url ?? null,
    import_country: (pick("matched_country") || "").replace(/^Країна пригону\s*/i, "") || null };
}
// стан авто з оголошення: що продавець сам написав про ДТП / ремонт; заперечення («не бита», «без ДТП») не рахуємо
function adCond(m: any) {
  const t = String(m?.autoData?.description ?? "").toLowerCase().replace(/\s+/g, " ");
  const neg = (i: number) => /(^|[\s,.(])(не|без|ні|жодн\w*|не був\w*( у| в)?|не була( у| в)?|не мала?)\s*$/.test(t.slice(Math.max(0, i - 22), i));
  let dtp = false, denied = false;
  for (const mm of t.matchAll(/дтп|б[иі]т(а|ий|ої|ого|у|і)(?![а-яіїєґ])|після удару|тотал|відновлен\w* після|кузовн\w* ремонт|фарбован\w*|підфарбован\w*|пофарбован\w*/g)) {
    const at = mm.index ?? 0, after = t.slice(at + mm[0].length, at + mm[0].length + 24);
    if (neg(at) || /^\s*(не\s+(був|була|було|потрапля\w*|бра\w*)|немає|відсутн\w*|ніколи не)/.test(after)) denied = true; else dtp = true;
  }
  const repair = /не на ходу|потребує ремонту|на запчастини|під відновлення|після потопу|утоплен/.test(t);
  const tc = m?.technicalCondition;
  return { dtp: dtp ? "mentioned" : denied ? "denied" : null, repair, checked: !!(m?.verifiedByInspectionCenter || m?.technicalChecked),
    condition: typeof tc === "string" ? tc : (tc?.title || tc?.name || null) };
}
// кожне оголошення, яке ми бачили, зберігаємо назавжди — так накопичується історія оголошень після їх зняття
function adCompact(id: string, m: any, photos: string[] | null) {
  return { id, url: m.linkToView ? "https://auto.ria.com/uk" + m.linkToView : null, title: m.title ?? null,
    usd: m.USD ?? null, uah: m.UAH ?? null, mileage_k: m.autoData?.raceInt ?? null, added: m.addDate ?? null, updated: m.updateDate ?? null,
    sold: m.soldDate || null, city: m.locationCityName ?? null, gearbox: m.autoData?.gearboxName ?? null, fuel: m.autoData?.fuelName ?? null,
    photos: photos && photos.length ? photos : (m.photoData?.seoLinkF ? [m.photoData.seoLinkF] : []), main_photo: m.photoData?.seoLinkF ?? null,
    photo_count: m.photoData?.count ?? null, cond: adCond(m) };
}
async function archiveAds(rows: { id: string; m: any; photos?: string[] | null }[]) {
  const recs = rows.filter((r) => r && r.m).map(({ id, m, photos }) => ({
    auto_id: String(id), vin: m.VIN ? String(m.VIN).toUpperCase() : null, plate: m.plateNumberData?.text ? normPlate(m.plateNumberData.text) : null,
    data: adCompact(String(id), m, photos ?? null), last_seen: new Date().toISOString() }));
  if (!recs.length) return;
  // фото збереженого раніше оголошення не затираємо коротшим списком
  const { data: old } = await sb().from("ria_ads_archive").select("auto_id, data").in("auto_id", recs.map((r) => r.auto_id));
  for (const r of recs) { const o = (old ?? []).find((x: any) => x.auto_id === r.auto_id); if (o && (o.data?.photos?.length ?? 0) > r.data.photos.length) r.data.photos = o.data.photos; }
  await sb().from("ria_ads_archive").upsert(recs, { onConflict: "auto_id" });
}
async function riaHistory(plate: string | null, vin: string | null) {
  const or = [vin ? `vin.eq.${vin}` : null, plate ? `plate.eq.${normPlate(plate)}` : null].filter(Boolean).join(",");
  if (!or) return [];
  const { data } = await sb().from("ria_ads_archive").select("data, first_seen, last_seen").or(or).order("first_seen", { ascending: false }).limit(10);
  return (data ?? []).map((x: any) => ({ ...x.data, first_seen: x.first_seen, last_seen: x.last_seen }));
}
async function riaFind(plate: string | null, vin: string | null, veh: any) {
  if (!RIA_KEY || (!plate && !vin)) return null;
  const ck = "ad:" + (vin || plate);
  const hit = await cacheGet(ck, 14);
  if (hit !== undefined) return hit;
  const out: any = { found: false, params: null, ad: null };
  try {
    out.params = await riaParams(vin || plate!).catch(() => null);
    const markId = veh.brand ? await riaMarkId(veh.brand) : null;
    const modelId = markId && veh.model ? await riaModelId(markId, veh.model) : null;
    const y = Number(veh.year) || 0;
    if (markId && modelId && y) {
      const base = `category_id=1&marka_id[0]=${markId}&model_id[0]=${modelId}&s_yers[0]=${y - 1}&po_yers[0]=${y + 1}&countpage=100`;
      // якщо платний пошук за VIN дав область, коробку й обʼєм — спершу вузький пошук (кілька оголошень замість сотні)
      let narrow = "";
      const su = out.params?.search_url ? new URL(out.params.search_url) : null;
      if (su) {
        const q = (k: string) => su.searchParams.get(k);
        if (q("region.id[0]")) narrow += `&state[0]=${q("region.id[0]")}&city[0]=0`;
        if (q("gearbox.id[0]")) narrow += `&gearbox[0]=${q("gearbox.id[0]")}`;
        if (q("engine.gte")) narrow += `&engineVolumeFrom=${q("engine.gte")}&engineVolumeTo=${q("engine.lte") || q("engine.gte")}`;
      }
      const lists = await Promise.all([narrow ? riaGet("/search", base + narrow).catch(() => null) : null, riaGet("/search", base)]);
      const ids: string[] = [...new Set(lists.flatMap((r: any) => r?.result?.search_result?.ids ?? []))].slice(0, 30) as string[];
      const P = plate ? normPlate(plate) : null;
      // перебираємо оголошення: збіг за VIN або держномером
      for (let i = 0; i < ids.length && !out.ad; i += 5) {
        const infos = await Promise.all(ids.slice(i, i + 5).map((id) => riaGet("/info", `auto_id=${id}`).then((a: any) => a && { ...a, _id: id }).catch(() => null)));
        const m: any = infos.find((a: any) => a && ((vin && String(a.VIN || "").toUpperCase() === vin) || (P && a.plateNumberData?.text && normPlate(a.plateNumberData.text) === P)));
        let photos: string[] | null = null;
        if (m) {
          const ph = await riaGet(`/fotos/${m._id}`).catch(() => null);
          const list = Object.values(ph?.data ?? {}).flatMap((x: any) => Object.values(x)) as any[];
          list.sort((a, b) => (b.isMain ? 1 : 0) - (a.isMain ? 1 : 0) || (a.sortingIndex ?? 0) - (b.sortingIndex ?? 0));
          photos = list.map((x) => x.formats?.[0]).filter(Boolean).slice(0, 12);
          out.ad = adCompact(m._id, m, photos);
        }
        await archiveAds(infos.filter(Boolean).map((a: any) => ({ id: a._id, m: a, photos: m && a._id === m._id ? photos : null }))).catch((e) => console.error("archive:", String(e)));
      }
    }
    out.found = !!(out.ad || out.params);
    await cacheSet(ck, out);
  } catch (e) {
    console.error("ria:", String(e));
    return out.params ? out : null;   // ліміт / збій — не кешуємо, спробуємо наступного разу
  }
  return out;
}

// ринкова ціна: середня ціна оголошень AUTO.RIA для тієї ж марки, моделі й року (безкоштовно у довідці, кеш 30 днів;
// нових запитів до RIA — не більше 300 на добу, щоб відкриті сторінки не з'їли ліміт API)
async function riaAvgPrice(veh: any) {
  const y = Number(veh.year) || 0;
  if (!RIA_KEY || !veh.brand || !veh.model || !y) return null;
  const markId = await riaMarkId(veh.brand).catch(() => null);
  const modelId = markId ? await riaModelId(markId, veh.model).catch(() => null) : null;
  if (!markId || !modelId) return null;
  const ck = `avg:${markId}:${modelId}:${y}`;
  const hit = await cacheGet(ck, 30);
  if (hit !== undefined) return hit;
  const dk = "avgq:" + new Date().toISOString().slice(0, 10);
  const used = Number(await cacheGet(dk, 2) ?? 0);
  if (used >= 300) return null;
  await cacheSet(dk, used + 1);
  try {
    const d: any = await riaGet("/average_price", `main_category=1&marka_id=${markId}&model_id=${modelId}&yers=${y}`);
    const pc = d?.percentiles ?? {};
    const n = Number(d?.total) || 0;
    const r = (x: any) => x ? Math.round(Number(x) / 100) * 100 : null;
    const out = n >= 3 ? { usd: r(d.interQuartileMean || d.arithmeticMean), low: r(pc["25.0"] ?? pc["25"]), high: r(pc["75.0"] ?? pc["75"]), n } : null;
    await cacheSet(ck, out);
    return out;
  } catch (e) {
    console.error("avg:", String(e));
    return null;
  }
}

async function buildReport(pq: { q: string; vin: boolean }, full: boolean) {
  const [m, { main, other, via }] = await Promise.all([meta(), collect(pq)]);
  const ops = m?.ops ?? {};
  const base = { q: pq.q, by: pq.vin ? "vin" : "plate", checked_at: new Date().toISOString(), data_at: m?.generated ?? null,
    data_until: (m?.sources ?? []).map((s: any) => s.year).sort().at(-1) ?? null };
  if (!main) {
    // немає в реєстраційних даних, але є в розшуку (напр. викрадене на окупованій території) — показуємо безкоштовно
    // номер без записів МВС: VIN з оголошення AUTO.RIA (архів) — для розшифрування й пошуку в розшуку
    const pv = pq.vin ? null : await plateVin(pq.q).catch(() => null);
    const hits = await wantedFor([pq.q, pv?.vin ?? ""]);   // null — джерело недоступне; {found:false} — перевірено, не в розшуку
    return { ...base, found: false, wanted: hits === null ? null : { found: hits.length > 0, items: hits.slice(0, 5) },
      ad_vin: pv?.vin ?? null, ad_source: pv?.source ?? null };
  }
  const evs = main.evs;
  const opName = (e: Ev) => ops[e[1]] ?? String(e[1] ?? "");
  const owners = evs.filter((e) => OWNER.has(String(e[1]))).length;
  const imported = evs.find((e) => IMPORT.has(String(e[1])));
  const isNew = evs.find((e) => NEWCAR.has(String(e[1])));
  const dealer = !isNew ? evs.find((e) => DEALER.has(String(e[1]))) : undefined;
  const last = evs.at(-1)!;
  const hits = await wantedFor([pq.q, main.vin]);   // факт розшуку показуємо всім, подробиці — у повному звіті
  const veh = vehicleInfo(evs);
  const vi = await vinDecode(main.vin, Number(veh.year) || null, full);
  const euro = euroClass(veh.fuel, Number(veh.year) || vi?.model_year || null);
  const origin = imported ? "import" : isNew ? "new" : dealer ? "dealer" : null;
  // безкоштовна довідка: дати, кількість власників, екоклас і звідки ввезено — під замком (видно, що вони є)
  const summary: any = {
    ...base, found: true, vehicle: veh, plate_via: via,   // "auto.ria" | "users" — номер привʼязано до VIN не з даних МВС
    vin_masked: main.vin ? main.vin.slice(0, 4) + "•••••••••" + main.vin.slice(-5) : null,
    vin_info: vi,
    events: evs.length, origin,
    last: { date: d8(last[0]), op: opName(last), region: REGIONS[last[3]] ?? null, owner: last[2] === "J" ? "юридична особа" : last[2] === "P" ? "фізична особа" : null },
    deregistered: isDereg(String(last[1])),
    other_vehicles: other.length,
    // історія починається з перереєстрації — перша реєстрація була раніше під іншим номером, у записах без VIN (до 2021 р.)
    history_partial: !evs.filter((e) => e[0] === evs[0][0]).some((e) => FIRST.has(String(e[1]))),   // у перший день може бути кілька операцій
    wanted_flag: hits === null ? null : hits.length > 0,
    locked: { first_date: true, owner_changes: true, euro: !!euro, market: !!vi?.market_known, history: evs.length, ria: !!RIA_KEY },
  };
  if (!full) {
    summary.last = { date: null, op: null, region: null, owner: null };   // останній запис — лише в повному звіті (порожні поля, а не null: старий кешований скрипт застосунку читає r.last.date)
    // тизер: справжнє фото з нашого архіву оголошень AUTO.RIA (лише база, без запитів до RIA) — показується розмитим
    const th = await riaHistory(pq.vin ? null : pq.q, main.vin || (pq.vin ? pq.q : null)).catch(() => []);
    const withPhoto = th.find((h: any) => h.photos && h.photos.length);
    const ad0: any = withPhoto || th[0];
    if (ad0) summary.ria_teaser = {
      photo: withPhoto ? withPhoto.photos[0] : null, photos: (withPhoto?.photos ?? []).slice(0, 3),
      photo_count: Math.max(withPhoto?.photo_count ?? 0, withPhoto?.photos?.length ?? 0), ads: th.length,
      // які поля відкриються в повному звіті (самі значення — ні)
      has: { usd: !!ad0.usd, mileage: ad0.mileage_k != null, gearbox: !!ad0.gearbox, fuel: !!ad0.fuel, city: !!ad0.city, date: !!ad0.added, sold: !!ad0.sold },
    };
    summary.market_price = await riaAvgPrice(veh).catch(() => null);
    return summary;
  }
  const [allPlates, ria] = await Promise.all([main.vin ? vplates(main.vin).catch(() => []) : Promise.resolve([]),
    riaFind(pq.vin ? null : pq.q, main.vin || (pq.vin ? pq.q : null), veh).catch(() => null)]);
  if (ria) {
    const hist = await riaHistory(pq.vin ? null : pq.q, main.vin || (pq.vin ? pq.q : null)).catch(() => []);
    ria.history = hist.filter((h: any) => !ria.ad || h.id !== ria.ad.id);
    if (ria.history.length) ria.found = true;
  }
  delete summary.locked;
  const [mp, safety] = await Promise.all([riaAvgPrice(veh).catch(() => null), safetyUS(veh, vi).catch(() => null)]);
  summary.market_price = mp;
  const rep: any = {
    ...summary, full: true, vin: main.vin || null, euro, euro_note: "орієнтовно, за роком випуску; у перехідні роки залежить від моделі",
    first_date: d8(evs[0][0]), owner_changes: owners, ria,
    imported: imported ? d8(imported[0]) : null, new_in_ua: isNew ? d8(isNew[0]) : null, dealer: dealer ? d8(dealer[0]) : null, plates: allPlates.length ? (pq.vin || allPlates.includes(pq.q) ? allPlates : [pq.q, ...allPlates]) : (pq.vin ? [] : [pq.q]),
    wanted: hits === null ? null : { found: hits.length > 0, items: hits.slice(0, 5) },
    history: evs.map((e) => ({ date: d8(e[0]), op: opName(e), code: e[1], owner: e[2] === "J" ? "юридична особа" : e[2] === "P" ? "фізична особа" : null,
      region: REGIONS[e[3]] ?? null, tsc: /^ТСЦ/.test(String(e[4] ?? "")) ? e[4] : null, color: e[8] || null, fuel: e[12] || null, capacity: e[13] ?? null, vin: e[16] || null })),
    previous_on_plate: other.map((g) => ({ vehicle: vehicleInfo(g.evs), from: d8(g.evs[0][0]), to: d8(g.evs.at(-1)![0]), events: g.evs.length })),
    safety, import_country: ria?.params?.import_country ?? null,
  };
  rep.mileage = mileageHistory(ria);
  rep.verdict = verdictOf(rep);
  return rep;
}

async function readBody(req: Request) {
  const text = await req.text();
  try { return JSON.parse(text); } catch (_) { /* далі */ }
  try { return JSON.parse(decodeURIComponent(text.replace(/\+/g, " "))); } catch (_) { /* далі */ }
  const form = new URLSearchParams(text);
  for (const [k, v] of form) { try { return JSON.parse(v ? k + "=" + v : k); } catch (_) { try { return JSON.parse(k); } catch (_) {} } }
  return {};
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const u = new URL(req.url);
  const ret = u.searchParams.get("return");
  if (ret) return new Response(null, { status: 303, headers: { Location: `https://forwardcarua.com/zvit-avto?t=${encodeURIComponent(ret)}` } });
  const xret = u.searchParams.get("xret");   // детальна перевірка: повернення з WayForPay на сторінку довідки
  if (xret) return new Response(null, { status: 303, headers: { Location: `https://forwardcarua.com/dovidka-avto?t=${encodeURIComponent(xret)}` } });
  if (req.method !== "POST") return new Response("ok");
  const db = sb();
  const p: Record<string, any> = await readBody(req);

  // ---- підтвердження оплати від WayForPay ----
  if (p.merchantSignature && p.orderReference) {
    const base = [p.merchantAccount, p.orderReference, p.amount, p.currency, p.authCode, p.cardPan, p.transactionStatus, p.reasonCode].join(";");
    if (!SECRET || hmac(base) !== p.merchantSignature) { console.error("bad signature", p.orderReference); return new Response("bad signature", { status: 400 }); }
    const tbl = String(p.orderReference).startsWith("vexp-") ? "vehicle_expert_orders" : "vehicle_orders";
    const { data: o } = await db.from(tbl).select("*").eq("order_reference", p.orderReference).maybeSingle();
    if (o && !["paid", "in_progress", "done"].includes(o.status)) {
      const ok = p.transactionStatus === "Approved" && Number(p.amount) >= Number(o.amount);
      await db.from(tbl).update(ok ? { status: "paid", paid_at: new Date().toISOString(), raw: p } : { status: String(p.transactionStatus || "declined").toLowerCase(), raw: p }).eq("id", o.id);
    }
    const time = Math.floor(Date.now() / 1000);
    return new Response(JSON.stringify({ orderReference: p.orderReference, status: "accept", time, signature: hmac([p.orderReference, "accept", time].join(";")) }),
      { headers: { "Content-Type": "application/json" } });
  }

  try {
    if (p.action === "suggest") return json({ items: await suggest(p.q) });

    if (p.action === "summary") {
      const pq = parseQ(p.q);
      if (!pq) return json({ error: "bad_query" }, 400);
      return json(await buildReport(pq, false));
    }

    // користувач повідомляє VIN для номера, якого немає в даних МВС; показуємо пару іншим лише після підтвердження з другого IP
    if (p.action === "link") {
      const pl = parseQ(p.q), vn = parseQ(p.vin);
      if (!pl || pl.vin || !vn || !vn.vin) return json({ error: "bad_query" }, 400);
      const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
      if (ip) {
        const { count } = await db.from("plate_vin_reports").select("id", { count: "exact", head: true }).eq("ip", ip).gt("created_at", new Date(Date.now() - 3600e3).toISOString());
        if ((count ?? 0) >= 10) return json({ error: "too_many" }, 429);
      }
      const { error } = await db.from("plate_vin_reports").insert({ plate: pl.q, vin: vn.q, ip, source: String(p.source ?? "").slice(0, 40) || null });
      if (error) { console.error("link:", error); return json({ error: "server_error" }, 500); }
      return json({ ok: true, plate: pl.q, vin: vn.q });
    }

    if (p.action === "full") {
      const pq = parseQ(p.q);
      if (!pq) return json({ error: "bad_query" }, 400);
      const jwt = req.headers.get("Authorization")?.replace("Bearer ", "") ?? "";
      const { data: { user } } = await db.auth.getUser(jwt);
      if (!user) return json({ error: "unauthorized" }, 401);
      const rep = await buildReport(pq, true);
      if (!rep.found) return json(rep);           // не знайдено — не списуємо
      const { data: ch, error } = await db.rpc("vehicle_check_charge", { p_user: user.id, p_q: pq.q, p_report: rep });
      if (error) {
        const m = String(error.message || "");
        const k = ["no_credits", "no_cabinet", "balance", "unavailable", "bad_query"].find((x) => m.includes(x));
        if (!k) console.error("charge:", error);
        return json({ error: k || "server_error" }, k === "balance" || k === "no_credits" ? 402 : k ? 400 : 500);
      }
      return json({ ...rep, ...ch });
    }

    if (p.action === "checkout") {
      if (!MERCHANT || !SECRET) return json({ error: "not_configured" }, 503);
      const pq = parseQ(p.q);
      const email = String(p.email ?? "").trim().toLowerCase();
      if (!pq) return json({ error: "bad_query" }, 400);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "bad_email" }, 400);
      if (!(await buildReport(pq, false)).found) return json({ error: "not_found" }, 404);   // не беремо гроші за порожній звіт
      const pack = [5, 10, 50].includes(Number(p.pack)) ? Number(p.pack) : 1;
      const { data: sp } = await db.from("service_prices").select("price, active").eq("code", pack > 1 ? "vehicle_pack" + pack : "vehicle_check").maybeSingle();
      if (!sp?.active) return json({ error: "unavailable" }, 503);
      const amount = Number(sp.price);
      const { count } = await db.from("vehicle_orders").select("id", { count: "exact", head: true }).eq("email", email).gt("created_at", new Date(Date.now() - 3600e3).toISOString());
      if ((count ?? 0) >= 10) return json({ error: "too_many" }, 429);
      const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
      const orderReference = `veh-${Date.now()}-${token.slice(0, 6)}`;
      const { error } = await db.from("vehicle_orders").insert({ token, q: pq.q, email, amount, order_reference: orderReference, pack });
      if (error) { console.error("order insert:", error); return json({ error: "server_error" }, 500); }
      const productName = pack > 1 ? `Пакет ${pack} перевірок авто (перша — ${pq.q})` : `Перевірка авто ${pq.q}`;
      const orderDate = Math.floor(Date.now() / 1000);
      const sig = hmac([MERCHANT, DOMAIN, orderReference, orderDate, amount, "UAH", productName, 1, amount].join(";"));
      const base = Deno.env.get("SUPABASE_URL");
      return json({ token, form: {
        merchantAccount: MERCHANT, merchantDomainName: DOMAIN, merchantSignature: sig, orderReference, orderDate, amount, currency: "UAH",
        productName: [productName], productPrice: [amount], productCount: [1], clientEmail: email, language: "UA",
        returnUrl: `${base}/functions/v1/vehicle-check?return=${token}`, serviceUrl: `${base}/functions/v1/vehicle-check`,
      } });
    }

    // ---- детальна перевірка за VIN (вручну, 500 грн): замовлення + форма WayForPay ----
    if (p.action === "expert_checkout") {
      if (!MERCHANT || !SECRET) return json({ error: "not_configured" }, 503);
      const pq = parseQ(p.q);
      const email = String(p.email ?? "").trim().toLowerCase();
      const phone = String(p.phone ?? "").replace(/[^\d+]/g, "").slice(0, 16) || null;
      if (!pq) return json({ error: "bad_query" }, 400);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "bad_email" }, 400);
      // VIN: з запиту, з реєстру МВС за номером, з оголошень, або вписаний клієнтом
      let vin: string | null = pq.vin ? pq.q : null, vehicle: string | null = null;
      if (!vin) {
        const { main } = await collect(pq);
        if (main?.vin) { vin = main.vin; const v = vehicleInfo(main.evs); vehicle = v ? [v.brand, v.model, v.year].filter(Boolean).join(" ") : null; }
        else vin = (await plateVin(pq.q).catch(() => null))?.vin ?? null;
      }
      const uv = String(p.vin ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (!vin && /^[A-HJ-NPR-Z0-9]{17}$/.test(uv)) vin = uv;
      if (!vin) return json({ error: "need_vin" }, 422);
      const { data: sp } = await db.from("service_prices").select("price, active").eq("code", "vehicle_expert").maybeSingle();
      if (!sp?.active) return json({ error: "unavailable" }, 503);
      const amount = Number(sp.price);
      const { count } = await db.from("vehicle_expert_orders").select("id", { count: "exact", head: true }).eq("email", email).gt("created_at", new Date(Date.now() - 3600e3).toISOString());
      if ((count ?? 0) >= 5) return json({ error: "too_many" }, 429);
      const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
      const orderReference = `vexp-${Date.now()}-${token.slice(0, 6)}`;
      const { error } = await db.from("vehicle_expert_orders").insert({ token, q: pq.q, vin, vehicle, email, phone, amount, order_reference: orderReference });
      if (error) { console.error("expert insert:", error); return json({ error: "server_error" }, 500); }
      const productName = `Детальна перевірка авто за VIN ${vin}`;
      const orderDate = Math.floor(Date.now() / 1000);
      const sig = hmac([MERCHANT, DOMAIN, orderReference, orderDate, amount, "UAH", productName, 1, amount].join(";"));
      const base = Deno.env.get("SUPABASE_URL");
      return json({ token, form: {
        merchantAccount: MERCHANT, merchantDomainName: DOMAIN, merchantSignature: sig, orderReference, orderDate, amount, currency: "UAH",
        productName: [productName], productPrice: [amount], productCount: [1], clientEmail: email, language: "UA",
        returnUrl: `${base}/functions/v1/vehicle-check?xret=${token}`, serviceUrl: `${base}/functions/v1/vehicle-check`,
      } });
    }
    // довідка для клієнта за токеном замовлення
    if (p.action === "expert_get") {
      const t = String(p.t ?? "");
      if (!/^[a-f0-9]{40}$/.test(t)) return json({ error: "bad_token" }, 400);
      const { data: o } = await db.from("vehicle_expert_orders").select("q, vin, vehicle, status, created_at, paid_at, done_at, result").eq("token", t).maybeSingle();
      if (!o) return json({ error: "not_found" }, 404);
      return json({ ...o, result: o.status === "done" ? o.result : null });
    }

    if (p.action === "report") {
      const token = String(p.token ?? "");
      if (!/^[a-f0-9]{40}$/.test(token)) return json({ error: "not_found" }, 404);
      const { data: o } = await db.from("vehicle_orders").select("*").eq("token", token).maybeSingle();
      if (!o) return json({ error: "not_found" }, 404);
      if (o.status !== "paid") return json({ status: o.status, q: o.q, amount: o.amount });
      if (!o.report) {
        const pq = parseQ(o.q)!;
        o.report = { ...await buildReport(pq, true), price: Number(o.amount), token: true };
        await db.from("vehicle_orders").update({ report: o.report }).eq("id", o.id);
      }
      const { data: cr } = await db.rpc("vehicle_credit_left", { p_token: token });
      return json({ status: "paid", report: o.report, credits: cr && cr.total > 0 ? cr : null });
    }

    // ---- пакети звітів ----
    if (p.action === "credits") {
      const t = String(p.credit ?? "");
      if (!/^[a-f0-9]{40}$/.test(t)) return json({ left: 0 });
      const { data: cr } = await db.rpc("vehicle_credit_left", { p_token: t });
      return json({ left: cr?.left ?? 0, total: cr?.total ?? 0 });
    }
    if (p.action === "redeem") {
      const t = String(p.credit ?? "");
      const pq = parseQ(p.q);
      if (!/^[a-f0-9]{40}$/.test(t)) return json({ error: "no_credits" }, 400);
      if (!pq) return json({ error: "bad_query" }, 400);
      if (!(await buildReport(pq, false)).found) return json({ error: "not_found" }, 404);   // не списуємо звіт за порожній номер
      const nt = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
      const { data, error } = await db.rpc("vehicle_credit_redeem", { p_token: t, p_q: pq.q, p_new_token: nt });
      if (error) return json({ error: String(error.message).includes("no_credits") ? "no_credits" : "server_error" }, 400);
      return json(data);
    }
    if (p.action === "buy_pack") {
      const jwt = req.headers.get("Authorization")?.replace("Bearer ", "") ?? "";
      const { data: { user } } = await db.auth.getUser(jwt);
      if (!user) return json({ error: "unauthorized" }, 401);
      const { data, error } = await db.rpc("vehicle_pack_buy", { p_user: user.id, p_pack: Number(p.pack) });
      if (error) {
        const m = String(error.message || "");
        const k = ["no_cabinet", "balance", "unavailable", "bad_pack"].find((x) => m.includes(x));
        if (!k) console.error("pack:", error);
        return json({ error: k || "server_error" }, k === "balance" ? 402 : 400);
      }
      return json(data);
    }
    return json({ error: "bad_request" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: String(e).includes("source") ? "unavailable" : "server_error" }, String(e).includes("source") ? 503 : 500);
  }
});
