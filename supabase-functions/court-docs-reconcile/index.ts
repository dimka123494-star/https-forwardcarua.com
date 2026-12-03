// Supabase Edge Function «court-docs-reconcile»: звіряє неоплачені замовлення документів до суду з WayForPay (CHECK_STATUS).
// Страховка на випадок, якщо callback WayForPay не дійшов. Виклик: pg_cron з x-cron-secret (кожні 15 хв) або вручну так само.
// Оплачено → status review/ready, paid_at, лист через court-docs {notify, kind:"paid"}. Деплой без verify_jwt.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { createHmac } from "node:crypto";

const pick = (...n: string[]) => n.map((x) => Deno.env.get(x)).find((v) => v && v.trim())?.trim() ?? "";
const MERCHANT = pick("WFP_MERCHANT", "WAYFORPAY_MERCHANT", "WAYFORPAY_MERCHANT_ACCOUNT", "WAYFORPAY_LOGIN", "WFP_MERCHANT_ACCOUNT", "MERCHANT_ACCOUNT");
const SECRET = pick("WFP_SECRET", "WAYFORPAY_SECRET", "WAYFORPAY_SECRET_KEY", "WAYFORPAY_MERCHANT_SECRET", "WFP_SECRET_KEY", "MERCHANT_SECRET_KEY");
const hmac = (s: string) => createHmac("md5", SECRET).update(s, "utf8").digest("hex");
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  const base = Deno.env.get("SUPABASE_URL")!;
  const db = createClient(base, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const ok = (await db.rpc("cron_secret_ok", { p: req.headers.get("x-cron-secret") ?? "" })).data;
  if (ok !== true) return json({ error: "forbidden" }, 403);
  const { data: rows } = await db.from("court_doc_orders").select("id, tier, amount, order_reference, status")
    .in("status", ["pending", "declined", "expired"]).gt("created_at", new Date(Date.now() - 48 * 3600e3).toISOString()).limit(50);
  const out: unknown[] = [];
  for (const o of rows ?? []) {
    const r = await fetch("https://api.wayforpay.com/api", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transactionType: "CHECK_STATUS", merchantAccount: MERCHANT, orderReference: o.order_reference, merchantSignature: hmac([MERCHANT, o.order_reference].join(";")), apiVersion: 1 }),
    });
    const w = await r.json().catch(() => ({}));
    out.push({ ref: o.order_reference, st: w.transactionStatus ?? null, reason: w.reason ?? null });
    if (w.transactionStatus === "Approved" && Number(w.amount) >= Number(o.amount)) {
      const { data: upd } = await db.from("court_doc_orders").update({ status: o.tier === "pro" ? "review" : "ready", paid_at: new Date().toISOString(), raw: { ...w, via: "check_status" } })
        .eq("id", o.id).in("status", ["pending", "declined", "expired"]).select("id").maybeSingle();
      if (upd) await fetch(`${base}/functions/v1/court-docs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ notify: o.id, kind: "paid" }) });
    }
  }
  return json({ checked: out.length, out });
});
