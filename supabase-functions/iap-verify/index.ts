// Supabase Edge Function «iap-verify»: покупка звіту в iOS-застосунку НомерОК через App Store (StoreKit 2).
//  POST {jws, q} → {token}   jws — transaction.jwsRepresentation з @capgo/native-purchases, q — номер або VIN.
// Перевіряємо підпис Apple (ланцюжок до Apple Root CA, бібліотека Apple), bundleId, продукт і що транзакцію
// ще не використано (order_reference = 'apple-<transactionId>' унікальний), створюємо vehicle_orders зі статусом paid
// і повертаємо token → застосунок відкриває /zvit-avto?t=token (звіт будується при першому відкритті, як після WayForPay).
// Секрети: APPLE_APP_ID (числовий Apple ID застосунку з App Store Connect; потрібен для продакшн-транзакцій).
// Деплой без verify_jwt: покупця ідентифікує підписана Apple транзакція.
import { SignedDataVerifier, Environment } from "npm:@apple/app-store-server-library@1";

const BUNDLE = "com.forwardcarua.nomerok";
const PRODUCTS: Record<string, number> = { "com.forwardcarua.nomerok.report": 1 };
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const SB = Deno.env.get("SUPABASE_URL")!, KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const rest = (path: string, init: RequestInit = {}) => fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", ...(init.headers ?? {}) } });

const LAT = "ABCEHIKMOPTXY", CYR = "АВСЕНІКМОРТХУ";
const tr = (s: string, a: string, b: string) => [...s].map((c) => { const i = a.indexOf(c); return i < 0 ? c : b[i]; }).join("");
function parseQ(raw: string): string | null {
  const s = String(raw ?? "").toUpperCase().replace(/[\s\-"'.]/g, "");
  if (!s) return null;
  const asVin = tr(s, CYR, LAT);
  if (/^[A-HJ-NPR-Z0-9]{17}$/.test(asVin) && /\d/.test(asVin) && /[A-Z]/.test(asVin)) return asVin;
  let p = tr(s, LAT, CYR);
  if (p.length === 8 && /^[А-ЯІЇЄ]{2}.{4}[А-ЯІЇЄA-Z]{2}$/.test(p)) p = p.slice(0, 2) + p.slice(2, 6).replace(/О/g, "0") + p.slice(6);
  return /^[0-9А-ЯІЇЄA-Z]{4,10}$/.test(p) && /\d/.test(p) ? p : null;
}

let roots: Uint8Array[] | null = null;
async function appleRoots() {
  if (roots) return roots;
  const urls = ["https://www.apple.com/certificateauthority/AppleRootCA-G3.cer", "https://www.apple.com/certificateauthority/AppleRootCA-G2.cer", "https://www.apple.com/appleca/AppleIncRootCertificate.cer"];
  roots = await Promise.all(urls.map(async (u) => new Uint8Array(await (await fetch(u)).arrayBuffer())));
  return roots;
}
async function verify(jws: string) {
  const r = await appleRoots();
  const appId = Number(Deno.env.get("APPLE_APP_ID") || 0) || undefined;
  const tries: [Environment, number | undefined][] = [[Environment.PRODUCTION, appId], [Environment.SANDBOX, undefined]];
  let last: unknown = null;
  for (const [env, id] of tries) {
    if (env === Environment.PRODUCTION && !id) continue;
    try { return await new SignedDataVerifier(r as any, true, env, BUNDLE, id).verifyAndDecodeTransaction(jws); } catch (e) { last = e; }
  }
  throw last ?? new Error("verify_failed");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const p = await req.json().catch(() => ({}));
    const q = parseQ(p.q);
    if (!q || typeof p.jws !== "string" || p.jws.split(".").length !== 3) return json({ error: "bad_request" }, 400);
    let t: any;
    try { t = await verify(p.jws); } catch (e) { console.error("verify", e); return json({ error: "invalid_transaction" }, 400); }
    if (t.bundleId !== BUNDLE || !PRODUCTS[t.productId] || t.revocationDate) return json({ error: "invalid_product" }, 400);
    const ref = `apple-${t.transactionId}`;
    // та сама транзакція вдруге (повтор після збою мережі) — віддаємо той самий звіт
    const ex = await rest(`vehicle_orders?select=token,q&order_reference=eq.${ref}&limit=1`);
    const prev = ex.ok ? await ex.json() : [];
    if (prev[0]) return json({ token: prev[0].token, q: prev[0].q, repeat: true });
    const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
    const amount = t.price ? Math.round(Number(t.price) / 10) / 100 : 0;   // StoreKit: ціна в мілі-одиницях валюти
    const ins = await rest("vehicle_orders", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({
      token, q, amount, status: "paid", paid_at: new Date().toISOString(), order_reference: ref, pack: 1,
      raw: { source: "apple", environment: t.environment, transactionId: t.transactionId, productId: t.productId, currency: t.currency ?? null, storefront: t.storefront ?? null },
    }) });
    if (!ins.ok) { console.error("insert", await ins.text()); return json({ error: "server_error" }, 500); }
    return json({ token, q });
  } catch (e) {
    console.error(e);
    return json({ error: "server_error" }, 500);
  }
});
