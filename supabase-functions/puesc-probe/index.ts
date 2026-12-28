// Supabase Edge Function «puesc-probe»: тимчасова перевірка зв'язку з ТЕСТОВИМ PUESC (te-ws.puesc.gov.pl).
//  POST {} → 1) чи відкривається WSDL з нашого сервера; 2) RMPD_406 з вигаданими даними через AcceptDocument (WS-Security PasswordDigest).
// Повертає лише коди й тексти помилок PUESC, без логіна й пароля. Секрети: PUESC_TEST_LOGIN, PUESC_TEST_PASSWORD.
import { createHash, randomBytes } from "node:crypto";
import { Buffer } from "node:buffer";

const URL_WS = "https://te-ws.puesc.gov.pl/seap_wsChannel/DocumentHandlingPort";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b, null, 1), { status: s, headers: { "Content-Type": "application/json" } });
const sha1 = (b: Buffer | string) => createHash("sha1").update(b).digest();
const cut = (s: string) => s.replace(/\s+/g, " ").slice(0, 1500);

function envelope(login: string, password: string, xml: string, action = "AcceptDocument", inner = "", replyEmail = "") {
  const nonce = randomBytes(16), created = new Date().toISOString();
  const digest = sha1(Buffer.concat([nonce, Buffer.from(created), Buffer.from(sha1(password).toString("base64"))])).toString("base64");
  return `<soapenv:Envelope xmlns:_v2="http://www.mf.gov.pl/uslugiBiznesowe/WsPull/Usluga/2014/01_v2_0" xmlns:_v21="http://www.mf.gov.pl/schematy/SISC/WsChannel/2014/01_v2_0" xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/">
<soapenv:Header xmlns:wsa="http://www.w3.org/2005/08/addressing">
<wsse:Security soapenv:mustUnderstand="1" xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd" xmlns:wsu="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">
<wsse:UsernameToken wsu:Id="UsernameToken-${crypto.randomUUID()}"><wsse:Username>${login}</wsse:Username>
<wsse:Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">${digest}</wsse:Password>
<wsse:Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">${nonce.toString("base64")}</wsse:Nonce>
<wsu:Created>${created}</wsu:Created></wsse:UsernameToken></wsse:Security>
<wsa:Action>${action}</wsa:Action><wsa:MessageID>uuid:${crypto.randomUUID()}</wsa:MessageID><wsa:To>${URL_WS}</wsa:To>
</soapenv:Header>
<soapenv:Body>${inner || `<_v2:AcceptDocumentRequest><_v21:document>
<_v21:content filename="RMPD_406_probe.xml" mime="application/xml">${btoa(unescape(encodeURIComponent(xml)))}</_v21:content>
<_v21:targetSystems><_v21:system>SENT</_v21:system></_v21:targetSystems>${replyEmail ? `<_v21:emailReplyList><_v21:email>${replyEmail}</_v21:email></_v21:emailReplyList>` : ""}
</_v21:document></_v2:AcceptDocumentRequest>`}</soapenv:Body></soapenv:Envelope>`;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method" }, 405);
  const body: any = await req.json().catch(() => ({}));
  // опис сервісу: які операції є (GetNextDocument тощо) і схема WS_CHANNEL
  if (body.action === "wsdl") {
    const w = await (await fetch(URL_WS + "?wsdl")).text();
    const ops = [...new Set([...w.matchAll(/<(?:wsdl:)?operation name="([^"]+)"/g)].map((m) => m[1]))];
    const imports = [...w.matchAll(/(?:schemaLocation|location)="([^"]+)"/g)].map((m) => m[1]);
    let xsd = "";
    for (const u of imports.filter((x) => /xsd/i.test(x)).slice(0, 3)) xsd += "\n#### " + u + "\n" + (await (await fetch(u.startsWith("http") ? u : URL_WS + u)).text()).slice(0, 12000);
    return json({ ops, imports, wsdl: w.slice(0, 6000), xsd });
  }
  const login = (Deno.env.get("PUESC_TEST_LOGIN") ?? "").trim(), password = Deno.env.get("PUESC_TEST_PASSWORD") ?? "";
  // забрати відповіді PUESC (RMPD_416 / RMPD_500 / UPO), до 5 за раз
  if (body.action === "pull") {
    const docs: unknown[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await fetch(URL_WS, { method: "POST", headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: "GetNextDocument" },
        body: envelope(login, password, "", "GetNextDocument", "<_v2:GetNextDocumentRequest><_v2:targetSystem>SENT</_v2:targetSystem></_v2:GetNextDocumentRequest>") });
      const t = await r.text();
      const b64 = t.match(/<(?:\w+:)?content[^>]*>([A-Za-z0-9+/=\s]+)<\/(?:\w+:)?content>/)?.[1];
      const name = t.match(/filename="([^"]*)"/)?.[1];
      if (!b64) { docs.push({ status: r.status, raw: cut(t).split(login).join("<login>") }); break; }
      const xml = new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
      docs.push({ name, xml: xml.split(login).join("<login>").slice(0, 6000) });
      if (!/hasNext="true"/.test(t)) break;
    }
    return json({ docs });
  }
  const out: Record<string, unknown> = { login_set: !!login, password_set: !!password };
  try {
    const w = await fetch(URL_WS + "?wsdl");
    const t = await w.text();
    out.wsdl = { status: w.status, blocked_by_incapsula: /Incapsula/i.test(t), is_wsdl: /definitions/i.test(t) };
  } catch (e) { out.wsdl = { error: String(e) }; }
  if (!login || !password) return json(out);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<RMPD_406 xmlns="http://www.mf.gov.pl/RMPD/2024/03/18/RMPD_406.xsd" xmlns:tp="http://www.mf.gov.pl/RMPD/2024/03/18/PTypes.xsd">
<RmpdNumber>RMPD20261223000001</RmpdNumber><TruckNumber>AC1234BB</TruckNumber><GeoLocatorNumber>Z17-AA00AA-3</GeoLocatorNumber>
<DocumentId>FC-PROBE-${Date.now()}</DocumentId>
${body.reply === "none" ? "" : body.reply === "ws" ? "<ResponseAddress><tp:WebServiceChannel><tp:WsFromSISC>true</tp:WsFromSISC></tp:WebServiceChannel></ResponseAddress>" : `<ResponseAddress><tp:EmailChannel><tp:EmailAddress1>${/^[^@\s]+@[^@\s]+$/.test(body.email ?? "") ? body.email : login}</tp:EmailAddress1></tp:EmailChannel></ResponseAddress>`}
<Statements><tp:Statement1>true</tp:Statement1><tp:FirstName>Dmytro</tp:FirstName><tp:LastName>Krykun</tp:LastName></Statements>
</RMPD_406>`;
  try {
    const r = await fetch(URL_WS, { method: "POST", headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: "AcceptDocument" }, body: envelope(login, password, xml, "AcceptDocument", "", /^[^@\s]+@[^@\s]+$/.test(body.email ?? "") ? body.email : "") });
    const t = await r.text();
    out.soap = { status: r.status, blocked_by_incapsula: /Incapsula/i.test(t), body: cut(t).split(login).join("<login>") };
  } catch (e) { out.soap = { error: String(e) }; }
  return json(out);
});
