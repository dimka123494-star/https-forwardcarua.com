// Supabase Edge Function «cmr-order»: CMR-накладна без реєстрації — форма на /cmr-nakladna, оплата карткою, документ на /cmr?t=<token>
//  POST {action:"checkout", email, number, data} → замовлення (cmr_orders) + поля форми WayForPay
//  POST від WayForPay (serviceUrl)               → позначає оплаченим, надсилає лист із посиланням
//  GET  ?return=<token>                          → 303 на /cmr?t=<token>
//  POST {action:"get", token}                    → документ (дані — лише після оплати)
//  POST {action:"save", token, number, data}     → безкоштовні правки оплаченої CMR (EDIT_DAYS днів)
// Деплой без verify_jwt: доступ до документа — за випадковим токеном.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { createHmac } from "node:crypto";

const pick = (...names: string[]) => names.map((n) => Deno.env.get(n)).find((v) => v && v.trim())?.trim() ?? "";
const MERCHANT = pick("WFP_MERCHANT", "WAYFORPAY_MERCHANT", "WAYFORPAY_MERCHANT_ACCOUNT", "WAYFORPAY_LOGIN", "WFP_MERCHANT_ACCOUNT", "MERCHANT_ACCOUNT");
const SECRET = pick("WFP_SECRET", "WAYFORPAY_SECRET", "WAYFORPAY_SECRET_KEY", "WAYFORPAY_MERCHANT_SECRET", "WFP_SECRET_KEY", "MERCHANT_SECRET_KEY");
const hmac = (s: string) => createHmac("md5", SECRET).update(s, "utf8").digest("hex");
const DOMAIN = "forwardcarua.com", SITE = "https://forwardcarua.com", EDIT_DAYS = 7;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

// лише відомі поля, з обмеженням довжини
const str = (v: unknown, n = 300) => String(v ?? "").trim().slice(0, n);
const day = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? "")) ? String(v) : "");
function clean(d: any) {
  const party = (p: any) => ({ name: str(p?.name, 200), address: str(p?.address, 300) });
  const goods = (Array.isArray(d?.goods) ? d.goods : []).slice(0, 4).map((x: any) => ({ marks: str(x?.marks, 80), packages: str(x?.packages, 20), packing: str(x?.packing, 80),
    nature: str(x?.nature, 200), stat: str(x?.stat, 20), gross: str(x?.gross, 20), volume: str(x?.volume, 20) })).filter((x: any) => Object.values(x).some(Boolean));
  return { sender: party(d?.sender), consignee: party(d?.consignee), carrier: party(d?.carrier), plate: str(d?.plate, 20), trailer: str(d?.trailer, 20),
    delivery_place: str(d?.delivery_place, 200), taking_place: str(d?.taking_place, 200), taking_date: day(d?.taking_date), goods, docs: str(d?.docs, 500), instructions: str(d?.instructions, 500),
    payment: d?.payment === "unfrei" ? "unfrei" : "frei", cod: str(d?.cod, 100), successive: str(d?.successive, 300), reservations: str(d?.reservations, 500), special: str(d?.special, 500),
    issue_place: str(d?.issue_place, 100), issue_date: day(d?.issue_date) };
}
const complete = (d: any) => !!(d.sender.name && d.consignee.name && d.carrier.name && d.delivery_place && d.taking_place && d.plate && d.goods.some((x: any) => x.nature));

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
async function mail(id: string) {
  // emailed_at ставимо атомарно — другий виклик нічого не надішле
  const { data: o } = await db.from("cmr_orders").update({ emailed_at: new Date().toISOString() }).eq("id", id).eq("status", "paid").is("emailed_at", null).select("*").maybeSingle();
  if (!o) return;
  const back = () => db.from("cmr_orders").update({ emailed_at: null }).eq("id", id);
  try {
    const key = Deno.env.get("RESEND_API_KEY") || (await db.from("app_secrets").select("value").eq("name", "RESEND_API_KEY").maybeSingle()).data?.value;
    if (!key) { await back(); return; }
    const url = `${SITE}/cmr?t=${o.token}`, what = [o.data.plate, o.data.taking_place && o.data.delivery_place ? `${o.data.taking_place} → ${o.data.delivery_place}` : ""].filter(Boolean).join(", ");
    const html = `<div style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:15px;line-height:1.55;color:#111;max-width:520px">
<p style="margin:0 0 12px">Дякуємо за оплату!</p>
<p style="margin:0 0 16px">Ваша CMR-накладна готова: ${esc(what)}. За посиланням можна завантажити PDF або надрукувати всі примірники.</p>
<p style="margin:0 0 20px"><a href="${url}" style="display:inline-block;background:#0F2942;color:#fff;text-decoration:none;font-weight:600;padding:12px 22px;border-radius:10px">Відкрити CMR</a></p>
<p style="margin:0 0 20px;color:#444">Оплачено ${esc(o.amount)} грн. Помилились у даних — виправте безкоштовно за цим самим посиланням протягом ${EDIT_DAYS} днів. Не пересилайте посилання стороннім. Питання — просто дайте відповідь на цей лист.</p>
<p style="margin:0;color:#888;font-size:12px">МитнийБрокер · forwardcarua.com</p></div>`;
    const text = `Дякуємо за оплату!\n\nВаша CMR-накладна готова: ${what}\n${url}\n\nОплачено ${o.amount} грн. Правки безкоштовні протягом ${EDIT_DAYS} днів за цим самим посиланням.\n\nМитнийБрокер · forwardcarua.com`;
    const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": `cmr-paid-${id}` },
      body: JSON.stringify({ from: "МитнийБрокер <noreply@mail.forwardcarua.com>", to: [o.email], reply_to: "custom@forwardcarua.com", subject: "Ваша CMR-накладна готова", html, text, tags: [{ name: "type", value: "cmr_paid" }] }), signal: AbortSignal.timeout(10000) });
    if (!r.ok) { console.error("resend", r.status, await r.text()); await back(); }
  } catch (e) { console.error("mail:", e); await back(); }
}

// WayForPay надсилає JSON, але з типом форми
async function readBody(req: Request) {
  const text = await req.text();
  try { return JSON.parse(text); } catch (_) { /* далі */ }
  try { return JSON.parse(decodeURIComponent(text.replace(/\+/g, " "))); } catch (_) { /* далі */ }
  for (const [k, v] of new URLSearchParams(text)) { try { return JSON.parse(v ? k + "=" + v : k); } catch (_) { try { return JSON.parse(k); } catch (_) { /* далі */ } } }
  return {};
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const ret = new URL(req.url).searchParams.get("return");
  if (ret) return new Response(null, { status: 303, headers: { Location: `${SITE}/cmr?t=${encodeURIComponent(ret)}` } });
  if (req.method !== "POST") return new Response("ok");
  const p: any = await readBody(req);

  if (p.merchantSignature && p.orderReference) {
    const base = [p.merchantAccount, p.orderReference, p.amount, p.currency, p.authCode, p.cardPan, p.transactionStatus, p.reasonCode].join(";");
    if (!SECRET || hmac(base) !== p.merchantSignature) { console.error("bad signature", p.orderReference); return new Response("bad signature", { status: 400 }); }
    const { data: o } = await db.from("cmr_orders").select("id, amount, status").eq("order_reference", p.orderReference).maybeSingle();
    if (o && o.status !== "paid") {
      const ok = p.transactionStatus === "Approved" && p.currency === "UAH" && Number(p.amount) >= Number(o.amount);
      const { error } = await db.from("cmr_orders").update(ok ? { status: "paid", paid_at: new Date().toISOString(), raw: p } : { status: String(p.transactionStatus || "declined").toLowerCase(), raw: p }).eq("id", o.id);
      if (error) { console.error("paid update:", error); return new Response("db error", { status: 500 }); }   // WayForPay повторить
      if (ok) await mail(o.id);
    }
    const time = Math.floor(Date.now() / 1000);
    return new Response(JSON.stringify({ orderReference: p.orderReference, status: "accept", time, signature: hmac([p.orderReference, "accept", time].join(";")) }), { headers: { "Content-Type": "application/json" } });
  }

  try {
    if (p.action === "checkout") {
      if (!MERCHANT || !SECRET) return json({ error: "not_configured" }, 503);
      const email = str(p.email, 200).toLowerCase(), data = clean(p.data), number = str(p.number, 40) || null;
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "bad_email" }, 400);
      if (!complete(data)) return json({ error: "incomplete" }, 400);
      const { data: sp } = await db.from("service_prices").select("price, active").eq("code", "cmr").maybeSingle();
      const amount = Number(sp?.price);
      if (!sp?.active || !(amount > 0)) return json({ error: "unavailable" }, 503);
      const { count } = await db.from("cmr_orders").select("id", { count: "exact", head: true }).eq("email", email).gt("created_at", new Date(Date.now() - 3600e3).toISOString());
      if ((count ?? 0) >= 20) return json({ error: "too_many" }, 429);
      const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
      const orderReference = `cmr-${Date.now()}-${token.slice(0, 6)}`;
      const { error } = await db.from("cmr_orders").insert({ token, email, number, data, amount, order_reference: orderReference });
      if (error) { console.error("insert:", error); return json({ error: "server_error" }, 500); }
      const productName = "CMR-накладна", orderDate = Math.floor(Date.now() / 1000), fn = `${Deno.env.get("SUPABASE_URL")}/functions/v1/cmr-order`;
      return json({ token, form: {
        merchantAccount: MERCHANT, merchantDomainName: DOMAIN, merchantSignature: hmac([MERCHANT, DOMAIN, orderReference, orderDate, amount, "UAH", productName, 1, amount].join(";")),
        orderReference, orderDate, amount, currency: "UAH", productName: [productName], productPrice: [amount], productCount: [1], clientEmail: email, language: "UA",
        returnUrl: `${fn}?return=${token}`, serviceUrl: fn } });
    }
    if (p.action === "get" || p.action === "save") {
      const token = String(p.token ?? "");
      if (!/^[a-f0-9]{40}$/.test(token)) return json({ error: "not_found" }, 404);
      const { data: o } = await db.from("cmr_orders").select("*").eq("token", token).maybeSingle();
      if (!o) return json({ error: "not_found" }, 404);
      if (o.status !== "paid") return json({ status: o.status, amount: Number(o.amount) });
      const until = new Date(new Date(o.paid_at).getTime() + EDIT_DAYS * 864e5).toISOString();
      const editable = Date.now() < new Date(until).getTime() && o.edits < 100;
      if (p.action === "save") {
        if (!editable) return json({ error: "edit_closed" }, 403);
        const data = clean(p.data);
        if (!complete(data)) return json({ error: "incomplete" }, 400);
        const { error } = await db.from("cmr_orders").update({ data, number: str(p.number, 40) || null, edits: o.edits + 1, updated_at: new Date().toISOString() }).eq("id", o.id);
        if (error) { console.error("save:", error); return json({ error: "server_error" }, 500); }
        return json({ ok: true });
      }
      if (!o.emailed_at) await mail(o.id);   // лист не пішов одразу після оплати — пробуємо ще раз
      return json({ status: "paid", id: o.id, number: o.number, data: o.data, amount: Number(o.amount), paid_at: o.paid_at, editable, edit_until: until });
    }
    return json({ error: "bad_request" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: "server_error" }, 500);
  }
});

