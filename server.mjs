import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { randomUUID } from "node:crypto";
import { chargeToken } from "./lib/nmi.mjs";

const root = process.cwd(), port = Number(process.env.PORT || 3000);
const types = { ".css": "text/css", ".html": "text/html", ".ico": "image/x-icon", ".jpg": "image/jpeg", ".js": "text/javascript", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".webp": "image/webp" };
const addOns = { vip: 27, roadmap: 67, empire: 147 }, recent = new Map();
const json = (res, status, value) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(value)); };
const body = req => new Promise((resolve, reject) => { let raw = ""; req.on("data", chunk => { raw += chunk; if (raw.length > 100000) reject(new Error("Request too large")); }); req.on("end", () => { try { resolve(JSON.parse(raw || "{}")); } catch { reject(new Error("Invalid request")); } }); req.on("error", reject); });
const clean = (value, max = 200) => String(value || "").trim().slice(0, max);
const clientIp = req => clean(req.headers["cf-connecting-ip"] || req.headers["x-forwarded-for"]?.split(",")[0] || req.socket.remoteAddress, 64).replace(/^::ffff:/, "");

async function api(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/health") return json(res, 200, { ok: true, gatewayConfigured: Boolean(process.env.NMI_PUBLIC_KEY && process.env.NMI_PRIVATE_KEY) });
  if (req.method === "GET" && url.pathname === "/api/checkout/config") {
    if (!process.env.NMI_PUBLIC_KEY || !process.env.NMI_PRIVATE_KEY) return json(res, 503, { error: "Checkout is not configured" });
    return json(res, 200, { publicKey: process.env.NMI_PUBLIC_KEY, environment: process.env.NMI_ENV || "production", baseAmount: 67 });
  }
  if (req.method === "POST" && url.pathname === "/api/checkout") {
    let input; try { input = await body(req); } catch (error) { return json(res, 400, { error: error.message }); }
    const customer = { firstName: clean(input.firstName, 80), lastName: clean(input.lastName, 80), email: clean(input.email, 254), phone: clean(input.phone, 40), address: clean(input.address, 160), city: clean(input.city, 100), state: clean(input.state, 40), zip: clean(input.zip, 20) };
    const paymentToken = clean(input.paymentToken, 500);
    if (!paymentToken || Object.values(customer).some(value => !value)) return json(res, 400, { error: "Complete every contact and billing field." });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email)) return json(res, 400, { error: "Enter a valid email address." });
    const selected = [...new Set(Array.isArray(input.addOns) ? input.addOns.filter(key => key in addOns) : [])];
    const amount = 67 + selected.reduce((sum, key) => sum + addOns[key], 0);
    const fingerprint = `${clientIp(req)}:${customer.email.toLowerCase()}:${paymentToken}`;
    if (recent.has(fingerprint) && Date.now() - recent.get(fingerprint) < 120000) return json(res, 409, { error: "This payment is already processing. Please do not submit it again." });
    recent.set(fingerprint, Date.now());
    try {
      const invoice = `OT-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
      const result = await chargeToken({ amount, paymentToken, customer, invoice, ip: clientIp(req) });
      console.log(JSON.stringify({ event: "payment_approved", invoice, transactionId: result.transactionId, amount, addOns: selected, email: customer.email }));
      return json(res, 200, { ok: true, next: `/confirmation-v2/?order=${encodeURIComponent(invoice)}` });
    } catch (error) {
      recent.delete(fingerprint);
      console.warn(JSON.stringify({ event: "payment_declined", code: error.code || "error", message: error.message, amount, email: customer.email }));
      return json(res, 402, { error: error.message || "Payment could not be completed", code: error.code || "declined" });
    }
  }
  return json(res, 404, { error: "Not found" });
}

createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://localhost"), pathname = url.pathname;
    if (pathname.startsWith("/api/")) return await api(request, response, url);
    if (pathname === "/") { response.writeHead(302, { Location: "/fb/" }); return response.end(); }
    let file = normalize(join(root, decodeURIComponent(pathname)));
    if (!file.startsWith(root)) { response.writeHead(403); return response.end("Forbidden"); }
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    if (!existsSync(file)) { response.writeHead(404); return response.end("Not found"); }
    response.writeHead(200, { "content-type": types[extname(file)] || "application/octet-stream", "cache-control": extname(file) === ".html" ? "no-cache" : "public, max-age=86400" });
    createReadStream(file).pipe(response);
  } catch (error) { console.error(error); json(response, 500, { error: "Server error" }); }
}).listen(port, "0.0.0.0", () => console.log(`One Tap: http://localhost:${port}/fb/`));
