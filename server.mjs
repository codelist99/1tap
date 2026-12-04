import { createReadStream, existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { chargeToken } from "./lib/nmi.mjs";
import { dbReady, initializeDatabase, query, upsertLead } from "./lib/database.mjs";

const root = process.cwd(), port = Number(process.env.PORT || 3000);
const types = { ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8", ".ico": "image/x-icon", ".jpg": "image/jpeg", ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".mp3": "audio/mpeg", ".png": "image/png", ".svg": "image/svg+xml", ".webp": "image/webp" };
const addOns = { vip: 27, roadmap: 67, empire: 147 }, recent = new Map();
const json = (res, status, value) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(value)); };
const body = req => new Promise((resolve, reject) => { let raw = ""; req.on("data", chunk => { raw += chunk; if (raw.length > 100000) reject(new Error("Request too large")); }); req.on("end", () => { try { resolve((req.headers["content-type"] || "").includes("application/json") ? JSON.parse(raw || "{}") : Object.fromEntries(new URLSearchParams(raw))); } catch { reject(new Error("Invalid request")); } }); req.on("error", reject); });
const clean = (value, max = 200) => String(value || "").trim().slice(0, max);
const gatewayConfigured = () => {
  const publicKey = clean(process.env.NMI_PUBLIC_KEY, 100), privateKey = clean(process.env.NMI_PRIVATE_KEY, 100);
  return publicKey.length >= 20 && privateKey.length >= 24 && !publicKey.includes("SENSITIVE") && !privateKey.includes("SENSITIVE");
};
const emailConfigured = () => clean(process.env.RESEND_API_KEY, 200).startsWith("re_") && clean(process.env.EMAIL_FROM, 200).includes("@") && !clean(process.env.EMAIL_FROM, 200).includes("SENSITIVE");
const clientIp = req => clean(req.headers["cf-connecting-ip"] || req.headers["x-forwarded-for"]?.split(",")[0] || req.socket.remoteAddress, 64).replace(/^::ffff:/, "");
const sessionSecret = () => process.env.SESSION_SECRET || "local-development-only";
const sign = value => createHmac("sha256", sessionSecret()).update(value).digest("hex");
const equal = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
const adminOk = req => { const cookie = String(req.headers.cookie || "").split(/;\s*/).find(item => item.startsWith("onetap_admin="))?.slice(13) || ""; const [stamp, signature] = cookie.split("."); return /^\d+$/.test(stamp) && Date.now() - Number(stamp) < 86400000 && equal(signature || "", sign(stamp)); };
const leadInput = input => ({ firstName: clean(input.firstName || input.fullName?.split(/\s+/)[0], 80), lastName: clean(input.lastName || input.fullName?.split(/\s+/).slice(1).join(" "), 80), email: clean(input.email || input.emailAddress, 254).toLowerCase(), phone: clean(input.phone || input.phoneNumber, 40), source: clean(input.source || "landing", 40), affId: clean(input.affId, 100), c1: clean(input.c1, 100), c2: clean(input.c2, 100), c3: clean(input.c3, 100), c4: clean(input.c4, 100), c5: clean(input.c5, 100) });
async function sendWelcomeEmail(customer, invoice) {
  if (!emailConfigured()) return { status: "not_configured", id: "" };
  const url = `${process.env.PUBLIC_APP_URL || "https://get1tap.dev"}/thankyou/?name=${encodeURIComponent(customer.firstName)}`;
  const response = await fetch("https://api.resend.com/emails", { method: "POST", headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, "content-type": "application/json" }, body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [customer.email], subject: "Your One Tap order is complete", html: `<div style="font-family:Arial,sans-serif;max-width:640px;margin:auto"><h1>Welcome to One Tap</h1><p>Hi ${customer.firstName.replace(/[<>&]/g, "")}, your order <b>${invoice}</b> is complete.</p><p><a href="${url}" style="display:inline-block;padding:14px 22px;background:#16a34a;color:#fff;text-decoration:none;border-radius:8px;font-weight:bold">Open Your Welcome Page</a></p><p>Call <a href="tel:+18085006015">(808) 500-6015</a> or <a href="https://cal.com/moneylabs/30min">schedule your onboarding call</a>.</p><p>For support or refunds, email support@kairostechnologylabs.com.</p></div>` }) });
  const data = await response.json(); if (!response.ok) throw new Error(data.message || "Email provider rejected message"); return { status: "sent", id: data.id || "" };
}

async function oneTapThankYou() {
  let html = await readFile(join(root, "thankyou", "index.html"), "utf8");
  html = html
    .replaceAll("WifiCode", "One Tap")
    .replaceAll("Wifi Code Account", "One Tap")
    .replaceAll("wificode@neoai.freshdesk.com", "support@kairostechnologylabs.com")
    .replaceAll("https://wificodemembers.com/auth/sign-up", "/api/onboarding/schedule")
    .replaceAll("https:\\u002F\\u002Fwificodemembers.com\\u002Fauth\\u002Fsign-up", "\\u002Fapi\\u002Fonboarding\\u002Fschedule")
    .replaceAll("Click Here To Sign Up", "Schedule Your Onboarding Call")
    .replaceAll("Sign Up For Your Account", "Schedule Your Onboarding Call")
    .replaceAll("STEP 3:", "STEP 2:")
    .replaceAll("https://getwificode.com/pp", "/disclosures/privacy.html")
    .replaceAll("https://getwificode.com/terms", "/disclosures/terms.html")
    .replaceAll("https://getwificode.com/compliance", "/disclosures/ftc-compliance.html");
  html = html
    .replace(/href="\/cdn-cgi\/l\/email-protection#[^"]+"/g, 'href="mailto:support@kairostechnologylabs.com"')
    .replace(/<script[^>]+email-decode\.min\.js[^>]*><\/script>/g, "");
  const adjustments = '<style>#row-6akI79Ag53,#heading-4D78-JK5XM,#image-oUaHP-YYRf,#button-6z3ECAhIQI,#heading-OH-br3GG9n,#image-Nhuus-AYlT,#button-IeaVABsPRw{display:none!important}</style>';
  return html.replace("</head>", `${adjustments}</head>`).replace("</body>", '<script src="/assets/onetap-thankyou.js?v=20261203-2" defer></script></body>');
}

async function api(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/health") return json(res, gatewayConfigured() && dbReady && emailConfigured() ? 200 : 503, { ok: gatewayConfigured() && dbReady && emailConfigured(), gatewayConfigured: gatewayConfigured(), databaseConfigured: dbReady, emailConfigured: emailConfigured() });
  if (req.method === "GET" && url.pathname === "/api/onboarding/schedule") { res.writeHead(302, { location: "https://cal.com/moneylabs/30min", "cache-control": "no-store" }); return res.end(); }
  if (req.method === "POST" && url.pathname === "/api/events") { res.writeHead(204, { "cache-control": "no-store" }); return res.end(); }
  if (req.method === "POST" && url.pathname === "/api/leads") {
    try { const input = leadInput(await body(req)); if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) return json(res, 400, { error: "Valid email required" }); const lead = await upsertLead(input); return json(res, 201, { ok: true, id: Number(lead.id) }); } catch (error) { console.error("Lead save failed", error.message); return json(res, 503, { error: "Lead could not be saved" }); }
  }
  if (req.method === "POST" && url.pathname === "/api/admin/login") {
    const input = await body(req), pin = clean(input.pin, 20), expected = process.env.ADMIN_PIN || "127";
    if (!equal(pin, expected)) return json(res, 401, { error: "Incorrect PIN" });
    const stamp = String(Date.now()); res.setHeader("set-cookie", `onetap_admin=${stamp}.${sign(stamp)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=86400`); return json(res, 200, { ok: true });
  }
  if (url.pathname.startsWith("/api/admin/") && !adminOk(req)) return json(res, 401, { error: "Unauthorized" });
  if (req.method === "GET" && url.pathname === "/api/admin/summary") {
    const [stats, leads, orders] = await Promise.all([
      query(`SELECT (SELECT COUNT(*) FROM leads)::int leads,(SELECT COUNT(DISTINCT lead_id) FROM orders WHERE status='paid')::int buyers,(SELECT COUNT(*) FROM orders)::int attempts,(SELECT COUNT(*) FROM orders WHERE status='declined')::int declines,COALESCE((SELECT SUM(amount) FROM orders WHERE status='paid'),0) revenue`),
      query(`SELECT l.*,EXISTS(SELECT 1 FROM orders o WHERE o.lead_id=l.id AND o.status='paid') buyer FROM leads l ORDER BY l.updated_at DESC LIMIT 500`),
      query(`SELECT o.*,l.first_name,l.last_name,l.email,l.phone FROM orders o LEFT JOIN leads l ON l.id=o.lead_id ORDER BY o.updated_at DESC LIMIT 500`)
    ]);
    return json(res, 200, { stats: stats.rows[0], leads: leads.rows, orders: orders.rows });
  }
  if (req.method === "DELETE" && /^\/api\/admin\/leads\/\d+$/.test(url.pathname)) {
    const id = Number(url.pathname.split("/").pop());
    const removed = await query(`DELETE FROM leads WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM orders WHERE lead_id=$1) RETURNING id`, [id]);
    return removed.rowCount ? json(res, 200, { ok: true }) : json(res, 409, { error: "Lead has orders or no longer exists" });
  }
  if (req.method === "GET" && url.pathname === "/api/checkout/config") {
    if (!gatewayConfigured()) return json(res, 503, { error: "Checkout is not configured" });
    return json(res, 200, { publicKey: process.env.NMI_PUBLIC_KEY, environment: process.env.NMI_ENV || "production", baseAmount: 67 });
  }
  if (req.method === "POST" && url.pathname === "/api/checkout") {
    let input; try { input = await body(req); } catch (error) { return json(res, 400, { error: error.message }); }
    const customer = { firstName: clean(input.firstName, 80), lastName: clean(input.lastName, 80), email: clean(input.email, 254).toLowerCase(), phone: clean(input.phone, 40), address: clean(input.address, 160), city: clean(input.city, 100), state: clean(input.state, 40), zip: clean(input.zip, 20) };
    const paymentToken = clean(input.paymentToken, 500);
    if (!paymentToken || Object.values(customer).some(value => !value)) return json(res, 400, { error: "Complete every contact and billing field." });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email)) return json(res, 400, { error: "Enter a valid email address." });
    const selected = [...new Set(Array.isArray(input.addOns) ? input.addOns.filter(key => key in addOns) : [])];
    const amount = 67 + selected.reduce((sum, key) => sum + addOns[key], 0);
    const fingerprint = `${clientIp(req)}:${customer.email.toLowerCase()}:${paymentToken}`;
    if (recent.has(fingerprint) && Date.now() - recent.get(fingerprint) < 120000) return json(res, 409, { error: "This payment is already processing. Please do not submit it again." });
    recent.set(fingerprint, Date.now());
    let orderId, invoice = `OT-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
    try {
      const lead = await upsertLead({ ...customer, source: "checkout", affId: clean(input.affId, 100), c1: clean(input.c1, 100), c2: clean(input.c2, 100), c3: clean(input.c3, 100), c4: clean(input.c4, 100), c5: clean(input.c5, 100) });
      orderId = (await query(`INSERT INTO orders(lead_id,invoice,amount,status,add_ons,ip_address) VALUES($1,$2,$3,'processing',$4,$5) RETURNING id`, [lead.id, invoice, amount, JSON.stringify(selected), clientIp(req)])).rows[0].id;
    } catch (error) {
      recent.delete(fingerprint);
      console.error("Checkout reporting unavailable", error.message);
      return json(res, 503, { error: "Checkout is temporarily unavailable. Your card was not charged." });
    }
    let result;
    try {
      result = await chargeToken({ amount, paymentToken, customer, invoice, ip: clientIp(req) });
    } catch (error) {
      recent.delete(fingerprint);
      await query(`UPDATE orders SET status='declined',response_code=$1,response_message=$2,updated_at=NOW() WHERE id=$3`, [clean(error.code || "error", 40), clean(error.message, 500), orderId]).catch(dbError => console.error("Decline reporting failed", dbError.message));
      console.warn(JSON.stringify({ event: "payment_declined", code: error.code || "error", message: error.message, amount }));
      return json(res, 402, { error: error.message || "Payment could not be completed", code: error.code || "declined" });
    }
    try {
      await query(`UPDATE orders SET status='paid',transaction_id=$1,response_code=$2,response_message='Approved',updated_at=NOW() WHERE id=$3`, [result.transactionId, result.responseCode, orderId]);
    } catch (error) {
      console.error(JSON.stringify({ event: "approved_payment_reporting_failed", invoice, transactionId: result.transactionId, message: error.message }));
    }
    try {
      const delivery = await sendWelcomeEmail(customer, invoice);
      await query(`UPDATE orders SET email_status=$1,email_id=$2 WHERE id=$3`, [delivery.status, delivery.id, orderId]);
    } catch (emailError) {
      await query(`UPDATE orders SET email_status='failed' WHERE id=$1`, [orderId]).catch(() => {});
      console.error("Welcome email failed", emailError.message);
    }
    console.log(JSON.stringify({ event: "payment_approved", invoice, transactionId: result.transactionId, amount, addOns: selected }));
    return json(res, 200, { ok: true, next: `/thankyou/?name=${encodeURIComponent(customer.firstName)}` });
  }
  return json(res, 404, { error: "Not found" });
}

createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://localhost"), pathname = url.pathname;
    if (pathname.startsWith("/api/")) return await api(request, response, url);
    if (pathname === "/") { response.writeHead(302, { Location: "/fb/" }); return response.end(); }
    if (pathname === "/confirmation-v2" || pathname.startsWith("/confirmation-v2/")) { response.writeHead(302, { Location: "/thankyou/" }); return response.end(); }
    if (pathname === "/thankyou" || pathname === "/thankyou/") { response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); return response.end(await oneTapThankYou()); }
    if (pathname === "/admin" || pathname === "/admin/") { const target = adminOk(request) ? "admin/index.html" : "admin/login.html"; response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); return createReadStream(join(root, target)).pipe(response); }
    let file = normalize(join(root, decodeURIComponent(pathname)));
    if (!file.startsWith(root)) { response.writeHead(403); return response.end("Forbidden"); }
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    if (!existsSync(file)) { response.writeHead(404); return response.end("Not found"); }
    response.writeHead(200, { "content-type": types[extname(file)] || "application/octet-stream", "cache-control": extname(file) === ".html" ? "no-cache" : "public, max-age=86400" });
    createReadStream(file).pipe(response);
  } catch (error) { console.error(error); json(response, 500, { error: "Server error" }); }
}).listen(port, "0.0.0.0", async () => { try { await initializeDatabase(); console.log(`One Tap: http://localhost:${port}/fb/`); } catch (error) { console.error("Database initialization failed", error); process.exit(1); } });
