// Supabase Edge Function «iap-verify»: покупка звіту в iOS-застосунку НомерОК через App Store (StoreKit 2).
//  POST {jws, q} → {token}   jws — transaction.jwsRepresentation з @capgo/native-purchases, q — номер або VIN.
//  Із JWT користувача (кабінет застосунку) → {credits:n, left}: куплені звіти зараховуються в пакет користувача
//  (vehicle_credits.user_id, token = 'apple-<transactionId>' — захист від повторного зарахування), а звіт
//  відкривається через vehicle-check {action:"full"} і зберігається в історії кабінету. Пакети 5/10 — лише з входом.
// Перевіряємо підпис Apple (ланцюжок до Apple Root CA, бібліотека Apple), bundleId, продукт і що транзакцію
// ще не використано (order_reference = 'apple-<transactionId>' унікальний), створюємо vehicle_orders зі статусом paid
// і повертаємо token → застосунок відкриває /zvit-avto?t=token (звіт будується при першому відкритті, як після WayForPay).
// Секрети: APPLE_APP_ID (числовий Apple ID застосунку з App Store Connect; потрібен для продакшн-транзакцій).
// Деплой без verify_jwt: покупця ідентифікує підписана Apple транзакція.
import * as x509 from "npm:@peculiar/x509@1.12.3";
x509.cryptoProvider.set(crypto);

const BUNDLE = "com.forwardcarua.nomerok";
const PRODUCTS: Record<string, number> = { "com.forwardcarua.nomerok.report": 1, "com.forwardcarua.nomerok.pack5": 5, "com.forwardcarua.nomerok.pack10": 10 };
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

// Перевірка JWS транзакції StoreKit 2 власними засобами (WebCrypto + @peculiar/x509): бібліотека Apple
// в Edge Runtime падає на crypto.X509Certificate.toString. Перевіряємо: x5c = [leaf, intermediate, root],
// root побайтово = Apple Root CA G3, підписи ланцюжка, OID-и Apple на сертифікатах, строк дії, підпис ES256.
const b64d = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
const same = (a: ArrayBuffer, b: ArrayBuffer) => { const x = new Uint8Array(a), y = new Uint8Array(b); return x.length === y.length && x.every((v, i) => v === y[i]); };
let rootG3: x509.X509Certificate | null = null;
async function appleRoot() {
  if (!rootG3) rootG3 = new x509.X509Certificate(new Uint8Array(await (await fetch("https://www.apple.com/certificateauthority/AppleRootCA-G3.cer")).arrayBuffer()));
  return rootG3;
}
async function verify(jws: string) {
  const [h, p, s] = jws.split(".");
  const head = JSON.parse(new TextDecoder().decode(b64d(h)));
  if (head.alg !== "ES256" || !Array.isArray(head.x5c) || head.x5c.length !== 3) throw new Error("bad_header");
  const [leaf, mid, root] = head.x5c.map((c: string) => new x509.X509Certificate(b64d(c)));
  const apple = await appleRoot();
  if (!same(root.rawData, apple.rawData)) throw new Error("bad_root");
  if (!(await mid.verify({ publicKey: apple.publicKey, signatureOnly: true }))) throw new Error("bad_mid_sig");
  if (!(await leaf.verify({ publicKey: mid.publicKey, signatureOnly: true }))) throw new Error("bad_leaf_sig");
  if (!leaf.getExtension("1.2.840.113635.100.6.11.1") || !mid.getExtension("1.2.840.113635.100.6.2.1")) throw new Error("bad_oid");
  const now = new Date();
  for (const c of [leaf, mid]) if (now < c.notBefore || now > c.notAfter) throw new Error("expired");
  const key = await leaf.publicKey.export({ name: "ECDSA", namedCurve: "P-256" }, ["verify"]);
  const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, b64d(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new Error("bad_sig");
  const t = JSON.parse(new TextDecoder().decode(b64d(p)));
  // продакшн-покупки — лише нашого застосунку (APPLE_APP_ID); Sandbox/TestFlight — без appAppleId
  // Apple ID застосунку НомерОК — 6849838442 (App Store Connect); APPLE_APP_ID — лише як додатковий дозволений
  const ids = [6849838442, Number(Deno.env.get("APPLE_APP_ID") || 0)].filter(Boolean);
  if (t.environment === "Production" && !ids.includes(Number(t.appAppleId))) { console.error("bad_app", t.appAppleId); throw new Error("bad_app"); }
  return t;
}

// Збій перевірки після оплати — записуємо в iap_failures і пишемо адмінам у Telegram (один раз на транзакцію),
// щоб жодна оплачена покупка не загубилась. Дані з JWS тут лише для журналу (підпис може бути не перевірено).
function peek(jws: string): any { try { return JSON.parse(new TextDecoder().decode(b64d(jws.split(".")[1]))); } catch { return {}; } }
async function fail(error: string, detail: string, jws: string, user: { id: string; email?: string } | null, q: string | null) {
  const t = peek(jws), tx = t.transactionId ? String(t.transactionId) : null;
  try {
    let seen = false;
    if (tx) { const r = await rest(`iap_failures?select=id&transaction_id=eq.${tx}&limit=1`); seen = r.ok && (await r.json()).length > 0; }
    await rest("iap_failures", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({
      user_id: user?.id ?? null, email: user?.email ?? null, q, error, detail: detail.slice(0, 500), transaction_id: tx,
      product_id: t.productId ?? null, environment: t.environment ?? null, jws: jws.slice(0, 20000) }) });
    const bot = (Deno.env.get("TG_BOT_TOKEN") ?? "").trim();
    if (seen || !bot || t.environment === "Sandbox" || t.environment === "Xcode") return;
    const adm = await (await rest("admins?select=user_id")).json();
    const ids = (adm ?? []).map((a: any) => a.user_id).join(",");
    const subs = ids ? await (await rest(`tg_subs?select=chat_id&user_id=in.(${ids})`)).json() : [];
    const esc = (x: string) => String(x ?? "").replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c]!));
    const text = `⚠️ <b>Оплата App Store не пройшла перевірку</b>\nПокупець: ${esc(user?.email ?? "без входу")}\nПродукт: ${esc(t.productId ?? "?")}${q ? `\nНомер: ${esc(q)}` : ""}\nПомилка: ${esc(error)} (${esc(detail.slice(0, 120))})\nЗастосунок повторить спробу сам; якщо ні — зарахуйте звіт вручну.`;
    for (const sb of subs ?? []) await fetch(`https://api.telegram.org/bot${bot}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: sb.chat_id, parse_mode: "HTML", text }) });
  } catch (e) { console.error("fail-log", e); }
}
const resolved = (tx: string) => rest(`iap_failures?transaction_id=eq.${tx}&resolved_at=is.null`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ resolved_at: new Date().toISOString() }) }).catch(() => null);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const p = await req.json().catch(() => ({}));
    const q = parseQ(p.q);
    if (typeof p.jws !== "string" || p.jws.split(".").length !== 3) return json({ error: "bad_request" }, 400);
    // користувач кабінету застосунку (необов'язково)
    let user: { id: string; email?: string } | null = null;
    const jwt = req.headers.get("Authorization")?.replace("Bearer ", "") ?? "";
    if (jwt && jwt.split(".").length === 3) {
      const u = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: KEY, Authorization: `Bearer ${jwt}` } });
      if (u.ok) { const d = await u.json(); if (d?.id) user = { id: d.id, email: d.email }; }
    }
    let t: any;
    try { t = await verify(p.jws); } catch (e) { console.error("verify", e); await fail("invalid_transaction", String((e as Error)?.message ?? e), p.jws, user, q); return json({ error: "invalid_transaction" }, 400); }
    if (t.bundleId !== BUNDLE || !PRODUCTS[t.productId] || t.revocationDate) { await fail("invalid_product", `${t.bundleId} ${t.productId} ${t.revocationDate ?? ""}`, p.jws, user, q); return json({ error: "invalid_product" }, 400); }
    const ref = `apple-${t.transactionId}`;
    const n = PRODUCTS[t.productId];
    const raw = { source: "apple", environment: t.environment, transactionId: t.transactionId, productId: t.productId, currency: t.currency ?? null, storefront: t.storefront ?? null };
    if (user) {
      // зарахування в пакет користувача; повтор тієї ж транзакції нічого не додає (унікальний token)
      const ins = await rest("vehicle_credits?on_conflict=token", { method: "POST", headers: { Prefer: "return=minimal,resolution=ignore-duplicates" }, body: JSON.stringify({ user_id: user.id, email: user.email ?? null, token: ref, total: n, used: 0, source: "apple" }) });
      if (!ins.ok) { const m = await ins.text(); console.error("credit", m); await fail("server_error", "credit " + m, p.jws, user, q); return json({ error: "server_error" }, 500); }
      await resolved(String(t.transactionId));
      const lr = await rest(`vehicle_credits?select=total,used&user_id=eq.${user.id}`);
      const left = (lr.ok ? await lr.json() : []).reduce((a: number, x: any) => a + x.total - x.used, 0);
      return json({ credits: n, left });
    }
    if (n > 1) return json({ error: "login_required" }, 401);
    if (!q) return json({ error: "bad_request" }, 400);
    // та сама транзакція вдруге (повтор після збою мережі) — віддаємо той самий звіт
    const ex = await rest(`vehicle_orders?select=token,q&order_reference=eq.${ref}&limit=1`);
    const prev = ex.ok ? await ex.json() : [];
    if (prev[0]) { await resolved(String(t.transactionId)); return json({ token: prev[0].token, q: prev[0].q, repeat: true }); }
    const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
    const amount = t.price ? Math.round(Number(t.price) / 10) / 100 : 0;   // StoreKit: ціна в мілі-одиницях валюти
    const ins = await rest("vehicle_orders", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({
      token, q, amount, status: "paid", paid_at: new Date().toISOString(), order_reference: ref, pack: 1,
      raw,
    }) });
    if (!ins.ok) { const m = await ins.text(); console.error("insert", m); await fail("server_error", "insert " + m, p.jws, user, q); return json({ error: "server_error" }, 500); }
    await resolved(String(t.transactionId));
    return json({ token, q });
  } catch (e) {
    console.error(e);
    return json({ error: "server_error" }, 500);
  }
});
