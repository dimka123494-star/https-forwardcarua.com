// Supabase Edge Function «lead-pay»: оплата карткою (WayForPay) заявки без реєстрації (таблиця doc_leads).
//  POST {action:'get', token}      → що й скільки оплачувати (без телефону й коментаря)
//  POST {action:'checkout', token} → поля форми WayForPay
//  POST від WayForPay (підпис)     → заявку позначено оплаченою, адміну Telegram
//  ?return=<token>                 → 303 на /oplata?t=<token>
// Суму виставляє адмін (doc_leads.amount). Деплой без verify_jwt: WayForPay не надсилає токен.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { createHmac } from "node:crypto";

const pick = (...names: string[]) => names.map((n) => Deno.env.get(n)).find((v) => v && v.trim())?.trim() ?? "";
const MERCHANT = pick("WFP_MERCHANT", "WAYFORPAY_MERCHANT", "WAYFORPAY_MERCHANT_ACCOUNT", "WAYFORPAY_LOGIN", "WFP_MERCHANT_ACCOUNT", "MERCHANT_ACCOUNT");
const SECRET = pick("WFP_SECRET", "WAYFORPAY_SECRET", "WAYFORPAY_SECRET_KEY", "WAYFORPAY_MERCHANT_SECRET", "WFP_SECRET_KEY", "MERCHANT_SECRET_KEY");
const hmac = (s: string) => createHmac("md5", SECRET).update(s, "utf8").digest("hex");
const DOMAIN = "forwardcarua.com", SITE = "https://forwardcarua.com";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const NAME: Record<string, string> = { rmpd: "Оформлення заявки RMPD", sent: "Доповнення заявки SENT", rmpd_fix: "Виправлення заявки RMPD" };
const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function readBody(req: Request) {
  const text = await req.text();
  try { return JSON.parse(text); } catch (_) { /* далі */ }
  try { return JSON.parse(decodeURIComponent(text.replace(/\+/g, " "))); } catch (_) { /* далі */ }
  for (const [k, v] of new URLSearchParams(text)) { try { return JSON.parse(v ? k + "=" + v : k); } catch (_) { try { return JSON.parse(k); } catch (_) { /* далі */ } } }
  return {};
}
async function tell(text: string) {
  const token = (Deno.env.get("TG_BOT_TOKEN") ?? "").trim(); if (!token) return;
  try {
    const { data: adm } = await db.from("admins").select("user_id");
    const { data: subs } = await db.from("tg_subs").select("chat_id").in("user_id", (adm ?? []).map((a: any) => a.user_id));
    for (const s of subs ?? []) await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: s.chat_id, parse_mode: "HTML", text }) });
  } catch (e) { console.error("tg:", e); }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const ret = new URL(req.url).searchParams.get("return");
  if (ret) return new Response(null, { status: 303, headers: { Location: `${SITE}/oplata?t=${encodeURIComponent(ret)}` } });
  if (req.method !== "POST") return new Response("ok");
  const p: any = await readBody(req);

  // ---- сповіщення WayForPay ----
  if (p.merchantSignature && p.orderReference) {
    const base = [p.merchantAccount, p.orderReference, p.amount, p.currency, p.authCode, p.cardPan, p.transactionStatus, p.reasonCode].join(";");
    if (!SECRET || hmac(base) !== p.merchantSignature) { console.error("bad signature", p.orderReference); return new Response("bad signature", { status: 400 }); }
    const id = Number(String(p.orderReference).match(/^lead-(\d+)-\d+$/)?.[1]);
    if (id && p.transactionStatus === "Approved" && p.currency === "UAH") {
      // paid_at is null — повторне сповіщення не дублює оплату
      const { data: r, error } = await db.from("doc_leads").update({ paid_at: new Date().toISOString(), paid_amount: Number(p.amount), pay_raw: p, updated_at: new Date().toISOString() })
        .eq("id", id).is("paid_at", null).select("id, kind, plate, amount").maybeSingle();
      if (error) { console.error("paid update:", error); return new Response("db error", { status: 500 }); }   // WayForPay повторить
      if (r) await tell(`💳 <b>Оплачено ${esc(p.amount)} грн</b>\n${esc(NAME[r.kind])} №${r.id} · ${esc(r.plate)}` + (Number(p.amount) < Number(r.amount) ? `\n⚠️ Виставлено ${esc(r.amount)} грн` : ""));
    }
    const time = Math.floor(Date.now() / 1000);
    return new Response(JSON.stringify({ orderReference: p.orderReference, status: "accept", time, signature: hmac([p.orderReference, "accept", time].join(";")) }), { headers: { "Content-Type": "application/json" } });
  }

  try {
    const token = String(p.token ?? "");
    if (!/^[a-f0-9]{40}$/.test(token)) return json({ error: "not_found" }, 404);
    const { data: r, error } = await db.from("doc_leads").select("id, kind, plate, amount, status, paid_at, paid_amount").eq("pay_token", token).maybeSingle();
    if (error) throw error;
    if (!r) return json({ error: "not_found" }, 404);
    const amount = Number(r.amount), name = NAME[r.kind], state = r.paid_at ? "paid" : r.status === "cancelled" ? "cancelled" : amount > 0 ? "due" : "no_bill";
    if (p.action === "get") return json({ id: r.id, name, plate: r.plate, state, amount: r.paid_at ? Number(r.paid_amount) : amount || null, paid_at: r.paid_at });
    if (p.action === "checkout") {
      if (state !== "due") return json({ error: state }, 409);
      if (!MERCHANT || !SECRET) return json({ error: "not_configured" }, 503);
      const orderReference = `lead-${r.id}-${Date.now()}`, orderDate = Math.floor(Date.now() / 1000), productName = `${name} №${r.id}`, fn = `${Deno.env.get("SUPABASE_URL")}/functions/v1/lead-pay`;
      return json({ form: {
        merchantAccount: MERCHANT, merchantDomainName: DOMAIN, merchantSignature: hmac([MERCHANT, DOMAIN, orderReference, orderDate, amount, "UAH", productName, 1, amount].join(";")),
        orderReference, orderDate, amount, currency: "UAH", productName: [productName], productPrice: [amount], productCount: [1], language: "UA", returnUrl: `${fn}?return=${token}`, serviceUrl: fn } });
    }
    return json({ error: "bad_request" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: "server_error" }, 500);
  }
});
