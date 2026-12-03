// Supabase Edge Function «court-docs»: конструктор документів до суду для advokat-poruch.com.
// Каталог (анкети + шаблони) — у таблиці court_doc_catalog (заливається з advokat-poruch.com/tools/docs_catalog.py
// через action upload_catalog з токеном app_secrets.COURT_DOCS_UPLOAD). Текст шаблону клієнт бачить лише після оплати.
//  POST {action:"preview", slug, answers}                 → перевірка анкети, судовий збір, початок документа
//  POST {action:"checkout", slug, answers, tier, email}   → замовлення + форма WayForPay (або waitlist, поки оплату не ввімкнено)
//  POST від WayForPay (serviceUrl)                       → оплачено: basic → ready, pro → review; листи
//  GET  ?ret=<token>                                     → 303 на advokat-poruch.com/dokument?t=<token>
//  POST {action:"get", t}                                → статус і (коли можна) повний документ
//  POST {action:"returned", t, note}                     → «суд повернув документ» (лише тариф pro) → адміну
//  POST {action:"test_paid", t} + JWT адміна              → позначити замовлення оплаченим без оплати (перевірка)
//  POST {notify:id, kind:"done"} (тригер БД)             → лист клієнту «документ перевірено»
// Деплой без verify_jwt.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { createHmac } from "node:crypto";

const pick = (...n: string[]) => n.map((x) => Deno.env.get(x)).find((v) => v && v.trim())?.trim() ?? "";
const MERCHANT = pick("WFP_MERCHANT", "WAYFORPAY_MERCHANT", "WAYFORPAY_MERCHANT_ACCOUNT", "WAYFORPAY_LOGIN", "WFP_MERCHANT_ACCOUNT", "MERCHANT_ACCOUNT");
const SECRET = pick("WFP_SECRET", "WAYFORPAY_SECRET", "WAYFORPAY_SECRET_KEY", "WAYFORPAY_MERCHANT_SECRET", "WFP_SECRET_KEY", "MERCHANT_SECRET_KEY");
const hmac = (s: string) => createHmac("md5", SECRET).update(s, "utf8").digest("hex");
const WFP_DOMAIN = Deno.env.get("COURT_DOCS_WFP_DOMAIN") ?? "forwardcarua.com";
const SITE = "https://advokat-poruch.com";
const FROM = Deno.env.get("COURT_DOCS_FROM") ?? "Адвокат Поруч <noreply@mail.forwardcarua.com>";
const REPLY = "advokatporuch@gmail.com";
const ADMIN_TO = (Deno.env.get("COURT_DOCS_ADMIN") ?? "dimka123494@gmail.com,advokatporuch@gmail.com").split(",").map((x) => x.trim()).filter(Boolean);
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const sb = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const rnd = (n = 20) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");

type Field = { id: string; label: string; type: string; required: boolean; options?: string[] };
type Doc = { title: string; kind: string; group: string; fee: string; fields: Field[]; template: string; price_field?: string; cat: string };
type Cat = { pm: number; prices: Record<string, Record<string, number>>; docs: Record<string, Doc> };

let CAT: Cat | null = null, CAT_AT = 0;
async function catalog(db: any): Promise<Cat> {
  if (CAT && Date.now() - CAT_AT < 300e3) return CAT;
  const { data } = await db.from("court_doc_catalog").select("data").eq("id", 1).maybeSingle();
  if (!data) throw new Error("no_catalog");
  CAT = data.data; CAT_AT = Date.now();
  return CAT!;
}
async function secret(db: any, name: string) {
  return Deno.env.get(name) ?? (await db.from("app_secrets").select("value").eq("name", name).maybeSingle()).data?.value ?? "";
}

// ── шаблон → текст → блоки ──────────────────────────────────────────────
const money = (n: number) => n.toLocaleString("uk-UA", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/ /g, " ") + " грн";
export function fee(c: Cat, d: Doc, a: Record<string, any>) {
  if (a.exempt) return { sum: 0, text: "позивач звільнений від сплати судового збору відповідно до ст. 5 Закону України «Про судовий збір»" };
  const pm = c.pm, k = 0.8, ec = " (з коефіцієнтом 0,8 за подання через «Електронний суд»)";
  const r = (x: number) => Math.round(x * 100) / 100;
  switch (d.fee) {
    case "none": return { sum: 0, text: "не сплачується (п. 3 ч. 1 ст. 5 Закону України «Про судовий збір»)" };
    case "consumer": return { sum: 0, text: "не сплачується (ч. 3 ст. 22 Закону України «Про захист прав споживачів»)" };
    case "zero": return { sum: 0, text: "не сплачується" };
    case "nonprop": { const s = r(0.4 * pm * k); return { sum: s, text: money(s) + ec }; }
    case "adm": case "special": { const s = r(0.2 * pm * k); return { sum: s, text: money(s) + ec }; }
    case "cancel_order": { const s = r(0.05 * pm * k); return { sum: s, text: money(s) + ec }; }
    case "prop": {
      const price = Number(String(a[d.price_field ?? ""] ?? "").replace(/[^\d.,]/g, "").replace(",", ".")) || 0;
      const s = r(Math.min(Math.max(price * 0.01, 0.4 * pm), 5 * pm) * k);
      return { sum: s, text: money(s) + ec };
    }
  }
  return { sum: 0, text: "____" };
}
export function normAnswers(d: Doc, raw: Record<string, any>) {
  const a: Record<string, any> = {}, missing: string[] = [];
  for (const f of d.fields) {
    let v = raw?.[f.id];
    if (f.type === "checkbox") { a[f.id] = v === true || v === "1" || v === "on" || v === "true"; continue; }
    v = String(v ?? "").replace(/\r/g, "").trim().slice(0, f.type === "textarea" ? 4000 : 400);
    if (f.type === "date" && /^\d{4}-\d{2}-\d{2}$/.test(v)) { const [y, m, dd] = v.split("-"); v = `${dd}.${m}.${y}`; }
    if (f.type === "select" && v && f.options && !f.options.includes(v)) v = "";
    if (f.required && !v) missing.push(f.id);
    a[f.id] = v;
  }
  return { a, missing };
}
export function fill(tpl: string, a: Record<string, any>) {
  let s = tpl, prev = "";
  while (s !== prev) {
    prev = s;
    s = s.replace(/\[\[if ([^\]]+)\]\]((?:(?!\[\[if )[\s\S])*?)\[\[\/if\]\]/, (_m, cond: string, body: string) => {
      let neg = false, c = cond.trim();
      if (c.startsWith("!")) { neg = true; c = c.slice(1); }
      let ok: boolean;
      const eq = c.indexOf("=");
      if (eq > 0) ok = String(a[c.slice(0, eq)] ?? "") === c.slice(eq + 1);
      else ok = !!a[c] && String(a[c]).trim() !== "";
      return (neg ? !ok : ok) ? body : "";
    });
  }
  // вміст полів не повинен ламати розмітку: прибираємо службові символи на початку рядків
  return s.replace(/\{\{(\w+)\}\}/g, (_m, k) => {
    const v = a[k];
    if (v === true) return "так";
    const t = String(v ?? "").trim();
    return t ? t.replace(/\n+/g, " ").replace(/^[\^#>\-]+\s*/, "") : "____";
  });
}
type Block = { t: "head" | "title" | "p" | "li" | "plain"; lines?: string[]; text?: string };
export function blocks(src: string): Block[] {
  const out: Block[] = [];
  for (const chunk of src.replace(/\r/g, "").split(/\n{2,}/)) {
    const lines = chunk.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim());
    if (!lines.length) continue;
    if (lines.every((l) => l.startsWith("^"))) { out.push({ t: "head", lines: lines.map((l) => l.slice(1).trim()) }); continue; }
    if (lines.every((l) => l.startsWith("#"))) { lines.forEach((l) => out.push({ t: "title", text: l.slice(1).trim() })); continue; }
    if (lines.every((l) => l.startsWith("- ") || l === "-")) { lines.forEach((l) => out.push({ t: "li", text: l.slice(2).trim() })); continue; }
    if (lines[0].startsWith(">")) { out.push({ t: "plain", text: lines.map((l) => l.replace(/^>/, "")).join("\n") }); continue; }
    // змішаний блок (наприклад, «Додатки:» + список)
    let para: string[] = [];
    const flush = () => { if (para.length) out.push({ t: "p", text: para.join(" ") }); para = []; };
    for (const l of lines) {
      if (l.startsWith("- ")) { flush(); out.push({ t: "li", text: l.slice(2).trim() }); }
      else if (l.startsWith("^")) { flush(); out.push({ t: "head", lines: [l.slice(1).trim()] }); }
      else para.push(l.trim());
    }
    flush();
  }
  return out;
}
export function render(c: Cat, d: Doc, a: Record<string, any>, email: string) {
  const fe = fee(c, d, a);
  const src = fill(d.template, { ...a, email: email || "____", _fee: fe.text, _today: "«___» ____________ 20___ р." });
  return { src, fee: fe };
}
export function teaser(bl: Block[]) {
  // показуємо шапку, назву й перший абзац; решта — лише «смужки» без тексту
  const shown: Block[] = []; let i = 0, paras = 0;
  for (; i < bl.length; i++) {
    const b = bl[i];
    if (b.t === "p") { if (paras >= 1) break; paras++; }
    if (b.t === "li") break;
    shown.push(b);
  }
  const rest = bl.slice(i).map((b) => ({ t: b.t, n: Math.min(6, Math.ceil(String(b.text ?? (b.lines ?? []).join(" ")).length / 90)) }));
  return { shown, rest };
}

// ── пошта ───────────────────────────────────────────────────────────────
async function mail(db: any, to: string[], subject: string, html: string, text: string, idem: string) {
  const key = await secret(db, "RESEND_API_KEY");
  if (!key) return false;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": idem },
    body: JSON.stringify({ from: FROM, to, reply_to: REPLY, subject, html, text, tags: [{ name: "type", value: "court_doc" }] }),
  });
  if (!r.ok) console.error("resend", r.status, await r.text());
  return r.ok;
}
const wrap = (b: string) => `<div style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:15px;line-height:1.55;color:#0B3B2E;max-width:540px">${b}<p style="margin:24px 0 0;color:#6b7a74;font-size:12px">Адвокат Поруч · advokat-poruch.com · +380 96 700 9902</p></div>`;
const btn = (url: string, t: string) => `<p style="margin:0 0 20px"><a href="${url}" style="display:inline-block;background:#0B3B2E;color:#fff;text-decoration:none;font-weight:600;padding:13px 24px">${t}</a></p>`;
async function notify(db: any, id: string, kind: string) {
  const col = kind === "paid" ? "paid_mailed_at" : kind === "done" ? "done_mailed_at" : kind === "returned" ? "returned_mailed_at" : "";
  if (!col) return { error: "bad_kind" };
  const { data: o } = await db.from("court_doc_orders").update({ [col]: new Date().toISOString() }).eq("id", id).is(col, null).select("*").maybeSingle();
  if (!o) return { skipped: true };
  const url = `${SITE}/dokument?t=${o.token}`;
  const pro = o.tier === "pro";
  if (kind === "paid") {
    if (pro) {
      await mail(db, [o.email], `Документ прийнято на перевірку адвокатом: ${o.title}`,
        wrap(`<p style="margin:0 0 12px">Дякуємо за оплату!</p><p style="margin:0 0 16px">Ваш документ «${esc(o.title)}» передано адвокату. Перевіримо й надішлемо готовий текст <b>протягом 24 годин</b>. Якщо будуть питання — зателефонуємо або напишемо.</p>${btn(url, "Статус документа")}<p style="margin:0;color:#43564F">Гарантія: якщо суд поверне документ через недоліки, виправимо безкоштовно — натисніть «Суд повернув документ» на сторінці документа.</p>`),
        `Дякуємо за оплату! Документ «${o.title}» передано адвокату, надішлемо протягом 24 годин.\nСтатус: ${url}`, `cdoc-paid-${o.id}`);
      await mail(db, ADMIN_TO, `⚖️ Нова перевірка документа: ${o.title}`,
        wrap(`<p style="margin:0 0 12px"><b>Оплачено ${esc(o.amount)} грн</b> — «З гарантією», строк 24 год.</p><p style="margin:0 0 16px">${esc(o.title)}<br>Клієнт: ${esc(o.answers?.p_name)}<br>Email: ${esc(o.email)}${o.phone ? "<br>Телефон: " + esc(o.phone) : ""}</p><p><a href="https://forwardcarua.com/admin#cdocs">Відкрити в адмінці</a></p>`),
        `Оплачено ${o.amount} грн — ${o.title}\n${o.answers?.p_name ?? ""}\n${o.email}\nhttps://forwardcarua.com/admin#cdocs`, `cdoc-admin-${o.id}`);
    } else {
      await mail(db, [o.email], `Ваш документ готовий: ${o.title}`,
        wrap(`<p style="margin:0 0 12px">Дякуємо за оплату!</p><p style="margin:0 0 16px">Документ «${esc(o.title)}» складено за вашими відповідями. Відкрийте його, перевірте дані, завантажте у Word чи PDF і подайте до суду.</p>${btn(url, "Відкрити документ")}<p style="margin:0;color:#43564F">Посилання постійне. Не пересилайте його стороннім — у документі ваші персональні дані.</p>`),
        `Документ «${o.title}» готовий: ${url}`, `cdoc-paid-${o.id}`);
    }
  } else if (kind === "done") {
    await mail(db, [o.email], `Адвокат перевірив документ: ${o.title}`,
      wrap(`<p style="margin:0 0 12px">Добрий день!</p><p style="margin:0 0 16px">Адвокат перевірив і доопрацював документ «${esc(o.title)}». Він готовий до подання до суду.</p>${o.client_note ? `<p style="margin:0 0 16px;padding:12px 14px;background:#FFF7E6;border-left:3px solid #8A5A12"><b>Від адвоката:</b><br>${esc(o.client_note).replace(/\n/g, "<br>")}</p>` : ""}${btn(url, "Відкрити документ")}<p style="margin:0;color:#43564F">На сторінці документа — інструкція, як подати через «Електронний суд». Якщо суд поверне документ через недоліки, виправимо безкоштовно.</p>`),
      `Адвокат перевірив документ «${o.title}»: ${url}${o.client_note ? "\n\nВід адвоката: " + o.client_note : ""}`, `cdoc-done-${o.id}-${o.reviewed_at ?? ""}`);
  } else {
    await mail(db, ADMIN_TO, `↩️ Суд повернув документ (гарантія): ${o.title}`,
      wrap(`<p style="margin:0 0 12px">Клієнт повідомив, що суд повернув документ.</p><p style="margin:0 0 16px">${esc(o.title)}<br>${esc(o.answers?.p_name)} · ${esc(o.email)}${o.phone ? " · " + esc(o.phone) : ""}<br>Коментар: ${esc(o.return_note)}</p><p><a href="https://forwardcarua.com/admin#cdocs">Відкрити в адмінці</a></p>`),
      `Суд повернув документ: ${o.title}\n${o.email}\n${o.return_note ?? ""}`, `cdoc-ret-${o.id}-${o.returned_at}`);
  }
  return { sent: 1 };
}

function wfpForm(o: { token: string; title: string; tier: string; amount: number; email: string; order_reference: string }) {
  const orderDate = Math.floor(Date.now() / 1000), amount = Number(o.amount);
  const productName = `${o.title}${o.tier === "pro" ? " (з перевіркою адвоката)" : ""}`;
  const sig = hmac([MERCHANT, WFP_DOMAIN, o.order_reference, orderDate, amount, "UAH", productName, 1, amount].join(";"));
  const base = Deno.env.get("SUPABASE_URL");
  return {
    token: o.token, action: "https://secure.wayforpay.com/pay", fields: {
      merchantAccount: MERCHANT, merchantDomainName: WFP_DOMAIN, merchantSignature: sig, orderReference: o.order_reference, orderDate, amount, currency: "UAH",
      productName: [productName], productPrice: [amount], productCount: [1], clientEmail: o.email, language: "UA",
      returnUrl: `${base}/functions/v1/court-docs?ret=${o.token}`, serviceUrl: `${base}/functions/v1/court-docs`,
    },
  };
}

async function readBody(req: Request) {
  // WayForPay шле JSON із content-type x-www-form-urlencoded — тож спершу пробуємо JSON
  const text = await req.text();
  try { const j = JSON.parse(text); if (j && typeof j === "object") return j; } catch (_) { /* далі */ }
  try { return JSON.parse(decodeURIComponent(text.replace(/\+/g, " "))); } catch (_) { /* далі */ }
  const form = new URLSearchParams(text);
  for (const [k, v] of form) { try { return JSON.parse(v ? k + "=" + v : k); } catch (_) { try { return JSON.parse(k); } catch (_) { /* */ } } }
  const o = Object.fromEntries(form);
  return o.merchantSignature || o.action ? o : {};
}
async function isAdmin(req: Request) {
  const auth = req.headers.get("authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return false;
  const u = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
  const { data } = await u.rpc("is_admin");
  return data === true;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url);
  const ret = url.searchParams.get("ret");
  if (ret) return new Response(null, { status: 303, headers: { Location: `${SITE}/dokument?t=${encodeURIComponent(ret)}&paid=1` } });
  if (req.method !== "POST") return new Response("ok");
  const db = sb();
  const p: Record<string, any> = await readBody(req);

  // ---- WayForPay ----
  if (p.merchantSignature && p.orderReference) {
    const base = [p.merchantAccount, p.orderReference, p.amount, p.currency, p.authCode, p.cardPan, p.transactionStatus, p.reasonCode].join(";");
    if (!SECRET || hmac(base) !== p.merchantSignature) { console.error("bad signature", p.orderReference); return new Response("bad signature", { status: 400 }); }
    const { data: o } = await db.from("court_doc_orders").select("*").eq("order_reference", p.orderReference).maybeSingle();
    if (o && ["pending", "declined", "expired"].includes(o.status)) {
      const ok = p.transactionStatus === "Approved" && Number(p.amount) >= Number(o.amount);
      await db.from("court_doc_orders").update(ok
        ? { status: o.tier === "pro" ? "review" : "ready", paid_at: new Date().toISOString(), raw: p }
        : { status: String(p.transactionStatus || "declined").toLowerCase(), raw: p }).eq("id", o.id);
      if (ok) await notify(db, o.id, "paid");
    }
    const time = Math.floor(Date.now() / 1000);
    return new Response(JSON.stringify({ orderReference: p.orderReference, status: "accept", time, signature: hmac([p.orderReference, "accept", time].join(";")) }), { headers: { "Content-Type": "application/json" } });
  }

  try {
    if (p.notify) return json(await notify(db, String(p.notify), String(p.kind ?? "")));

    if (p.action === "upload_catalog") {
      const tok = await secret(db, "COURT_DOCS_UPLOAD");
      if (!tok || p.token !== tok || !p.data?.docs) return json({ error: "forbidden" }, 403);
      await db.from("court_doc_catalog").upsert({ id: 1, data: p.data, updated_at: new Date().toISOString() });
      CAT = null;
      return json({ ok: true, docs: Object.keys(p.data.docs).length });
    }

    if (p.action === "prices") {
      const c = await catalog(db);
      return json({ prices: c.prices, groups: Object.fromEntries(Object.entries(c.docs).map(([k, d]) => [k, d.group])), pay: (await secret(db, "COURT_DOCS_PAY")) === "on" });
    }

    if (p.action === "preview" || p.action === "checkout") {
      const c = await catalog(db);
      const d = c.docs[String(p.slug ?? "")];
      if (!d) return json({ error: "bad_doc" }, 400);
      const { a, missing } = normAnswers(d, p.answers ?? {});
      if (missing.length) return json({ error: "missing", missing }, 422);
      const email = String(p.email ?? "").trim().toLowerCase();
      const { src, fee: fe } = render(c, d, a, email);
      const pr = c.prices[d.group];
      if (p.action === "preview") return json({ ...teaser(blocks(src)), fee: fe, prices: pr });

      const tier = p.tier === "pro" ? "pro" : "basic";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json({ error: "bad_email" }, 422);
      if (!p.consent) return json({ error: "consent" }, 422);
      const since = new Date(Date.now() - 3600e3).toISOString();
      const { count } = await db.from("court_doc_orders").select("id", { count: "exact", head: true }).eq("email", email).gt("created_at", since);
      if ((count ?? 0) >= 10) return json({ error: "rate" }, 429);
      const amount = pr[tier];
      const token = rnd(20), orderReference = "cdoc-" + rnd(8);
      const payOn = (await secret(db, "COURT_DOCS_PAY")) === "on" && !!MERCHANT && !!SECRET;
      const row = { token, slug: p.slug, title: d.title, tier, amount, email, phone: String(p.phone ?? "").slice(0, 40) || null, answers: a, src, status: payOn ? "pending" : "waitlist", order_reference: orderReference, utm: p.utm ?? null };
      const { error } = await db.from("court_doc_orders").insert(row);
      if (error) throw error;
      if (!payOn) {
        await mail(db, ADMIN_TO, `🕓 Хотіли купити документ (оплата ще не ввімкнена): ${d.title}`,
          wrap(`<p>${esc(d.title)} · ${tier === "pro" ? "З гарантією" : "Шаблон"} · ${amount} грн<br>${esc(a.p_name)} · ${esc(email)}${row.phone ? " · " + esc(row.phone) : ""}</p>`),
          `${d.title} · ${tier} · ${amount} грн\n${email}`, `cdoc-wait-${token}`);
        return json({ waitlist: true, token });
      }
      return json(wfpForm({ token, title: d.title, tier, amount, email, order_reference: orderReference }));
    }

    // повторна оплата неоплаченого замовлення (з листа-нагадування або сторінки документа)
    if (p.action === "repay") {
      const { data: o } = await db.from("court_doc_orders").select("id, token, title, tier, amount, email, status").eq("token", String(p.t ?? "")).maybeSingle();
      if (!o || !["pending", "declined", "expired", "waitlist"].includes(o.status)) return json({ error: "not_allowed" }, 400);
      if ((await secret(db, "COURT_DOCS_PAY")) !== "on" || !MERCHANT || !SECRET) return json({ error: "pay_off" }, 409);
      const order_reference = "cdoc-" + rnd(8);
      await db.from("court_doc_orders").update({ order_reference, status: "pending" }).eq("id", o.id);
      return json(wfpForm({ ...o, order_reference }));
    }

    // нагадування тим, хто склав документ, але не оплатив (pg_cron кожні 15 хв, з x-cron-secret)
    if (p.action === "remind") {
      const ok = (await db.rpc("cron_secret_ok", { p: req.headers.get("x-cron-secret") ?? "" })).data;
      if (ok !== true) return json({ error: "forbidden" }, 403);
      const now = Date.now();
      const { data: pend } = await db.from("court_doc_orders").select("id, token, slug, title, tier, amount, email")
        .in("status", ["pending", "declined", "expired"]).is("reminded_at", null)
        .lt("created_at", new Date(now - 3600e3).toISOString()).gt("created_at", new Date(now - 24 * 3600e3).toISOString()).limit(30);
      let sent = 0;
      const seen = new Set<string>();
      for (const o of pend ?? []) {
        await db.from("court_doc_orders").update({ reminded_at: new Date().toISOString() }).eq("id", o.id);
        const k = o.email + "|" + o.slug;
        if (seen.has(k)) continue;
        seen.add(k);
        const { count } = await db.from("court_doc_orders").select("id", { count: "exact", head: true }).eq("email", o.email).eq("slug", o.slug).not("paid_at", "is", null);
        if ((count ?? 0) > 0) continue;
        const url = `${SITE}/dokument?t=${o.token}&utm_source=email&utm_medium=reminder`;
        const pro = o.tier === "pro";
        const okm = await mail(db, [o.email], `Ваш документ «${o.title}» чекає на оплату`,
          wrap(`<p style="margin:0 0 12px">Добрий день!</p><p style="margin:0 0 16px">Ви склали документ <b>«${esc(o.title)}»</b> на advokat-poruch.com, але оплата не завершилась. Документ збережено — оплатіть, і ${pro ? "адвокат перевірить його протягом 24 годин" : "він одразу відкриється"}.</p>${btn(url, `Оплатити ${esc(o.amount)} грн і отримати документ`)}${pro ? `<p style="margin:0 0 16px;color:#43564F">Тариф «З гарантією»: якщо суд поверне документ через недоліки, виправимо безкоштовно.</p>` : ""}<p style="margin:0;color:#43564F">Не пройшла картка чи є питання? Просто дайте відповідь на цей лист або зателефонуйте: +380 96 700 9902.</p>`),
          `Ви склали документ «${o.title}», але оплата не завершилась. Оплатити й отримати документ (${o.amount} грн): ${url}\nПитання — відповідайте на цей лист або +380 96 700 9902.`, `cdoc-remind-${o.id}`);
        if (okm) sent++;
      }
      return json({ checked: (pend ?? []).length, sent });
    }

    if (p.action === "get") {
      const t = String(p.t ?? "");
      if (t.length < 20) return json({ error: "not_found" }, 404);
      const { data: o } = await db.from("court_doc_orders").select("slug, title, tier, amount, status, created_at, paid_at, reviewed_at, returned_at, client_note, src").eq("token", t).maybeSingle();
      if (!o) return json({ error: "not_found" }, 404);
      const open = (o.tier === "basic" && ["ready", "test"].includes(o.status)) || (o.tier === "pro" && ["done", "returned"].includes(o.status));
      const { src, client_note, ...meta } = o;
      return json({ ...meta, client_note: open ? client_note : null, blocks: open ? blocks(src) : null });
    }

    if (p.action === "returned") {
      const t = String(p.t ?? "");
      const { data: o } = await db.from("court_doc_orders").select("id, tier, status").eq("token", t).maybeSingle();
      if (!o || o.tier !== "pro" || o.status !== "done") return json({ error: "not_allowed" }, 400);
      await db.from("court_doc_orders").update({ status: "returned", return_note: String(p.note ?? "").slice(0, 2000), returned_at: new Date().toISOString(), returned_mailed_at: null }).eq("id", o.id);
      await notify(db, o.id, "returned");
      return json({ ok: true });
    }

    if (p.action === "test_paid") {
      if (!(await isAdmin(req))) return json({ error: "forbidden" }, 403);
      const { data: o } = await db.from("court_doc_orders").select("*").eq("token", String(p.t ?? "")).maybeSingle();
      if (!o) return json({ error: "not_found" }, 404);
      await db.from("court_doc_orders").update({ status: o.tier === "pro" ? "review" : "ready", paid_at: new Date().toISOString(), raw: { test: true }, amount: 0 }).eq("id", o.id);
      await notify(db, o.id, "paid");
      return json({ ok: true });
    }
    console.error("bad_action", JSON.stringify(p).slice(0, 300));
    return json({ error: "bad_action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: "server", message: String((e as Error)?.message ?? e) }, 500);
  }
});
