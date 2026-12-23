// Supabase Edge Function «doc-lead»: заявка перевізника без реєстрації (форма assets/js/doc-lead.js).
//  POST {kind:'rmpd'|'sent'|'rmpd_fix', plate, phone, contact_via?, trailer?, route_from?, route_to?, entry_date?, doc_number?, note?, source?, website?}
//      → запис у doc_leads і сповіщення адміну в Telegram та на пошту → {ok, id}
// Деплой без verify_jwt: форма працює без кабінету. Захист: приховане поле, ліміт за IP і телефоном, перевірка полів.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, SITE = "https://forwardcarua.com", OWNER = "custom@forwardcarua.com";
const db = createClient(Deno.env.get("SUPABASE_URL")!, KEY);
const LAT = "ABCEHIKMOPTXY", CYR = "АВСЕНІКМОРТХУ";
const plateOf = (v: unknown) => [...String(v ?? "").toUpperCase().replace(/[\s\-.]/g, "")].map((c) => { const i = CYR.indexOf(c); return i < 0 ? c : LAT[i]; }).join("");
const str = (v: unknown, n: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n) || null;
const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const TITLE: Record<string, string> = { rmpd: "Нова заявка RMPD", sent: "Доповнити SENT", rmpd_fix: "Проблема з RMPD" };
const VIA: Record<string, string> = { call: "дзвінок", telegram: "Telegram", viber: "Viber", whatsapp: "WhatsApp" };

function phoneOf(v: unknown) {
  let d = String(v ?? "").replace(/\D/g, "").replace(/^00/, "");
  if (/^0\d{9}$/.test(d)) d = "38" + d;
  else if (/^80\d{9}$/.test(d)) d = "3" + d;
  return /^\d{10,15}$/.test(d) && !(d.startsWith("380") && d.length !== 12) ? "+" + d : null;
}
async function sha(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

async function notify(r: any) {
  const lines = [
    `Авто: ${r.plate}${r.trailer ? " / " + r.trailer : ""}`,
    r.route_from || r.route_to ? `Маршрут: ${r.route_from ?? "?"} → ${r.route_to ?? "?"}` : "",
    r.entry_date ? `Вʼїзд: ${r.entry_date.split("-").reverse().join(".")}` : "",
    r.doc_number ? `Номер ${r.kind === "sent" ? "SENT" : "RMPD"}: ${r.doc_number}` : "",
    r.note ? `Коментар: ${r.note}` : "",
  ].filter(Boolean);
  const head = `${r.is_test ? "ТЕСТ · " : ""}${TITLE[r.kind]} №${r.id}`, contact = `${r.phone}${r.contact_via ? ` (${VIA[r.contact_via]})` : ""}`;
  let ok = false;
  const token = (Deno.env.get("TG_BOT_TOKEN") ?? "").trim();
  if (token) try {
    const { data: adm } = await db.from("admins").select("user_id");
    const { data: subs } = await db.from("tg_subs").select("chat_id, prefs").in("user_id", (adm ?? []).map((a: any) => a.user_id));
    for (const s of (subs ?? []).filter((x: any) => x.prefs?.rmpd !== false)) {
      const t = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: s.chat_id, parse_mode: "HTML", disable_web_page_preview: true,
          text: `📥 <b>${esc(head)}</b> · без реєстрації\n☎️ ${esc(contact)}\n${lines.map(esc).join("\n")}`,
          reply_markup: { inline_keyboard: [[{ text: "Відкрити в адмінці", url: `${SITE}/admin#leads` }]] } }) });
      if (t.ok) ok = true; else console.error("tg", t.status, await t.text());
    }
  } catch (e) { console.error("tg:", e); }
  try {
    const key = Deno.env.get("RESEND_API_KEY") || (await db.from("app_secrets").select("value").eq("name", "RESEND_API_KEY").maybeSingle()).data?.value;
    if (key) {
      const m = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": `doc-lead-${r.id}` },
        body: JSON.stringify({ from: "МитнийБрокер <noreply@mail.forwardcarua.com>", to: [OWNER], subject: `${head}: ${r.plate}`, text: `${head}\nТелефон: ${contact}\n${lines.join("\n")}\n\n${SITE}/admin#leads` }) });
      if (m.ok) ok = true; else console.error("resend", m.status, await m.text());
    }
  } catch (e) { console.error("mail:", e); }
  if (ok) await db.from("doc_leads").update({ notified_at: new Date().toISOString() }).eq("id", r.id);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  try {
    const p: any = await req.json().catch(() => ({}));
    if (p.website) return json({ ok: true, id: 0 });   // приховане поле заповнюють лише боти
    if (!TITLE[p.kind]) return json({ error: "bad_kind" }, 400);
    const plate = plateOf(p.plate);
    if (!/^[A-ZА-ЯІЇЄ0-9]{4,12}$/.test(plate) || !/\d/.test(plate)) return json({ error: "bad_plate" }, 400);
    const phone = phoneOf(p.phone);
    if (!phone) return json({ error: "bad_phone" }, 400);
    const { data: ru, error: e0 } = await db.rpc("is_ru_contact", { p_phone: phone, p_email: null });
    if (e0) throw e0;
    if (ru) return json({ error: "ru_blocked" }, 403);
    const from = str(p.route_from, 120), to = str(p.route_to, 120), num = str(p.doc_number, 40)?.toUpperCase() ?? null;
    if (p.kind === "rmpd" && (!from || !to)) return json({ error: "bad_route" }, 400);

    const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim(), ip_hash = await sha(ip + "|" + KEY.slice(-16));
    const since = new Date(Date.now() - 3600e3).toISOString();
    const [a, b] = await Promise.all([
      db.from("doc_leads").select("id", { count: "exact", head: true }).eq("ip_hash", ip_hash).gt("created_at", since),
      db.from("doc_leads").select("id", { count: "exact", head: true }).eq("phone", phone).gt("created_at", since)]);
    if ((a.count ?? 0) >= 10 || (b.count ?? 0) >= 10) return json({ error: "too_many" }, 429);

    const { data: r, error } = await db.from("doc_leads").insert({
      kind: p.kind, plate, phone, contact_via: VIA[p.contact_via] ? p.contact_via : null, trailer: p.trailer ? plateOf(p.trailer).slice(0, 12) || null : null,
      route_from: from, route_to: to, entry_date: /^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(String(p.entry_date ?? "")) ? p.entry_date : null,
      doc_number: num, note: str(p.note, 600), source: str(p.source, 200), ip_hash, is_test: /ТЕСТ-CLAUDE/.test(String(p.note ?? "")),
    }).select("*").single();
    if (error) throw error;
    await notify(r);
    return json({ ok: true, id: r.id });
  } catch (e) {
    console.error(e);
    return json({ error: "server_error" }, 500);
  }
});
