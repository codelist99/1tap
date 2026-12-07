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

const reportRange = url => {
  const end = new Date(url.searchParams.get("end") || Date.now());
  const start = new Date(url.searchParams.get("start") || new Date(end.getFullYear(), end.getMonth(), 1));
  if (!Number.isFinite(start.valueOf()) || !Number.isFinite(end.valueOf()) || start >= end) throw new Error("Invalid reporting range");
  return { start: start.toISOString(), end: end.toISOString() };
};
const pagination = (url, total, pageSize = 50) => { const pages = Math.max(1, Math.ceil(total / pageSize)), page = Math.min(pages, Math.max(1, Number(url.searchParams.get("page")) || 1)); return { page, pageSize, total, pages, offset: (page - 1) * pageSize }; };
const csvCell = value => `"${String(value ?? "").replaceAll('"', '""')}"`;
async function campaignReport(url) {
  const range = reportRange(url), params = [range.start, range.end];
  const [eventTotals, leadTotals, orderTotals, routes, devices, payments, offers, attribution, trend] = await Promise.all([
    query(`SELECT COUNT(*) FILTER(WHERE type='page_view')::int views,COUNT(DISTINCT NULLIF(session_id,'')) FILTER(WHERE type='page_view')::int visitors,COUNT(DISTINCT NULLIF(session_id,'')) FILTER(WHERE type IN ('video_unmuted','video_play'))::int video_engaged,COUNT(DISTINCT NULLIF(session_id,'')) FILTER(WHERE type='video_25')::int video_25,COUNT(DISTINCT NULLIF(session_id,'')) FILTER(WHERE type='video_50')::int video_50,COUNT(DISTINCT NULLIF(session_id,'')) FILTER(WHERE type='video_75')::int video_75,COUNT(DISTINCT NULLIF(session_id,'')) FILTER(WHERE type='video_100')::int video_100,COUNT(DISTINCT NULLIF(session_id,'')) FILTER(WHERE page LIKE '/checkout%')::int checkout_visitors,COUNT(DISTINCT NULLIF(session_id,'')) FILTER(WHERE type='checkout_started')::int checkout_started,COUNT(*) FILTER(WHERE type='webinar_click')::int step2_webinar_clicks,COUNT(DISTINCT NULLIF(session_id,'')) FILTER(WHERE type='webinar_click')::int step2_webinar_clickers,COUNT(DISTINCT NULLIF(session_id,'')) FILTER(WHERE page LIKE '/thankyou%')::int thankyou_visitors FROM events WHERE created_at >= $1 AND created_at < $2`, params),
    query(`SELECT COUNT(*)::int leads FROM leads WHERE created_at >= $1 AND created_at < $2`, params),
    query(`SELECT COUNT(*)::int attempts,COUNT(*) FILTER(WHERE status='paid')::int approvals,COUNT(*) FILTER(WHERE status='declined')::int declines,COUNT(*) FILTER(WHERE status NOT IN ('paid','declined','processing'))::int errors,COUNT(DISTINCT lead_id) FILTER(WHERE status='paid')::int buyers,COUNT(DISTINCT lead_id)::int payment_people,COUNT(DISTINCT lead_id) FILTER(WHERE status='declined')::int declined_people,COALESCE(SUM(amount) FILTER(WHERE status='paid'),0)::numeric revenue,COALESCE(SUM(refunded_amount),0)::numeric refunds FROM orders WHERE updated_at >= $1 AND updated_at < $2`, params),
    query(`SELECT page path,COUNT(DISTINCT NULLIF(session_id,''))::int visitors,COUNT(*)::int views FROM events WHERE type='page_view' AND created_at >= $1 AND created_at < $2 GROUP BY page ORDER BY views DESC`, params),
    query(`SELECT COALESCE(NULLIF(device,''),'Unknown') device,COUNT(DISTINCT NULLIF(session_id,''))::int visitors FROM events WHERE created_at >= $1 AND created_at < $2 GROUP BY 1 ORDER BY visitors DESC`, params),
    query(`SELECT COALESCE(NULLIF(response_code,''),'—') response_code,COALESCE(NULLIF(response_message,''),'No response') response,gateway,status,COUNT(*)::int attempts,COUNT(DISTINCT lead_id)::int people,COALESCE(SUM(amount),0)::numeric amount FROM orders WHERE updated_at >= $1 AND updated_at < $2 GROUP BY 1,2,3,4 ORDER BY attempts DESC`, params),
    query(`SELECT offer_key,product_name,COUNT(DISTINCT lead_id)::int people,COUNT(*)::int attempts,COUNT(*) FILTER(WHERE status='paid')::int approvals,COUNT(*) FILTER(WHERE status='declined')::int declines,COALESCE(SUM(amount) FILTER(WHERE status='paid'),0)::numeric revenue FROM orders WHERE updated_at >= $1 AND updated_at < $2 GROUP BY offer_key,product_name ORDER BY revenue DESC`, params),
    query(`SELECT COALESCE(NULLIF(source,''),'direct') source,COALESCE(NULLIF(c1,''),'—') campaign,COUNT(*)::int leads,COUNT(*) FILTER(WHERE EXISTS(SELECT 1 FROM orders o WHERE o.lead_id=l.id AND o.status='paid'))::int buyers FROM leads l WHERE created_at >= $1 AND created_at < $2 GROUP BY 1,2 ORDER BY leads DESC`, params),
    query(`SELECT DATE_TRUNC('day',d)::text bucket,COALESCE((SELECT COUNT(*) FROM events e WHERE e.type='page_view' AND DATE_TRUNC('day',e.created_at)=d),0)::int views,COALESCE((SELECT COUNT(*) FROM leads l WHERE DATE_TRUNC('day',l.created_at)=d),0)::int leads,COALESCE((SELECT SUM(amount) FROM orders o WHERE o.status='paid' AND DATE_TRUNC('day',o.updated_at)=d),0)::numeric revenue FROM GENERATE_SERIES(DATE_TRUNC('day',$1::timestamptz),DATE_TRUNC('day',$2::timestamptz),INTERVAL '1 day') d ORDER BY d`, params)
  ]);
  const e = eventTotals.rows[0], l = leadTotals.rows[0], o = orderTotals.rows[0], visitors = Number(e.visitors), leads = Number(l.leads), buyers = Number(o.buyers), approvals = Number(o.approvals), attempts = Number(o.attempts), revenue = Number(o.revenue), refunds = Number(o.refunds);
  const spend = Number((await query(`SELECT COALESCE(SUM(amount),0) amount,COALESCE(SUM(clicks),0)::int clicks,COALESCE(SUM(impressions),0)::int impressions FROM traffic_spend WHERE spend_date >= $1::date AND spend_date < $2::date`, params)).rows[0].amount);
  const spendStats = (await query(`SELECT COALESCE(SUM(clicks),0)::int clicks,COALESCE(SUM(impressions),0)::int impressions FROM traffic_spend WHERE spend_date >= $1::date AND spend_date < $2::date`, params)).rows[0];
  return { range, summary: { ...e, ...o, leads, buyers, revenue, refunds, net_revenue: revenue - refunds, attempts, approvals, declines:Number(o.declines), errors:Number(o.errors), payment_people:Number(o.payment_people), declined_people:Number(o.declined_people), approval_rate: attempts ? Number((approvals / attempts * 100).toFixed(1)) : 0, conversion: visitors ? Number((buyers / visitors * 100).toFixed(1)) : 0, lead_conversion: leads ? Number((buyers / leads * 100).toFixed(1)) : 0, aov: approvals ? revenue / approvals : 0, rpv: visitors ? revenue / visitors : 0, rpl: leads ? revenue / leads : 0, traffic_spend:spend, ad_clicks:Number(spendStats.clicks), ad_impressions:Number(spendStats.impressions), chargebacks_count:0, chargeback_sales_count:approvals }, routes:routes.rows, devices:devices.rows, payments:payments.rows, offers:offers.rows, attribution:attribution.rows, trend:trend.rows };
}

async function api(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/health") return json(res, gatewayConfigured() && dbReady && emailConfigured() ? 200 : 503, { ok: gatewayConfigured() && dbReady && emailConfigured(), gatewayConfigured: gatewayConfigured(), databaseConfigured: dbReady, emailConfigured: emailConfigured() });
  if (req.method === "GET" && url.pathname === "/api/onboarding/schedule") { res.writeHead(302, { location: "https://cal.com/moneylabs/30min", "cache-control": "no-store" }); return res.end(); }
  if (req.method === "POST" && url.pathname === "/api/events") {
    const x=await body(req); await query(`INSERT INTO events(type,page,session_id,device,aid,tid,utm_source,utm_campaign) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[clean(x.type,60),clean(x.page,200),clean(x.session_id,100),clean(x.device,30),clean(x.aid,100),clean(x.tid,100),clean(x.utm_source,100),clean(x.utm_campaign,100)]).catch(error=>console.error("Event save failed",error.message)); res.writeHead(204,{"cache-control":"no-store"}); return res.end();
  }
  if (req.method === "POST" && url.pathname === "/api/leads") {
    try { const input = leadInput(await body(req)); if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) return json(res, 400, { error: "Valid email required" }); const lead = await upsertLead(input); return json(res, 201, { ok: true, id: Number(lead.id) }); } catch (error) { console.error("Lead save failed", error.message); return json(res, 503, { error: "Lead could not be saved" }); }
  }
  if (req.method === "POST" && url.pathname === "/api/admin/login") {
    const input = await body(req), pin = clean(input.pin, 20), expected = process.env.ADMIN_PIN || "127";
    if (!equal(pin, expected)) return json(res, 401, { error: "Incorrect PIN" });
    const stamp = String(Date.now()); res.setHeader("set-cookie", `onetap_admin=${stamp}.${sign(stamp)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=86400`); return json(res, 200, { ok: true });
  }
  if (url.pathname.startsWith("/api/admin/") && !adminOk(req)) return json(res, 401, { error: "Unauthorized" });
  if (req.method === "GET" && url.pathname === "/api/admin/report") return json(res, 200, await campaignReport(url));
  if (req.method === "GET" && url.pathname === "/api/admin/dashboard") {
    const [counts, automations] = await Promise.all([
      query(`SELECT (SELECT COUNT(*) FROM leads)::int leads,(SELECT COUNT(DISTINCT lead_id) FROM orders WHERE status='paid')::int buyers,(SELECT COUNT(*) FROM orders)::int attempts,(SELECT COUNT(*) FROM orders WHERE status='declined')::int declined,COALESCE((SELECT SUM(amount) FROM orders WHERE status='paid'),0) revenue,(SELECT COUNT(*) FROM events WHERE type='page_view')::int page_views`),
      query(`SELECT * FROM automations ORDER BY created_at DESC`)
    ]);
    const s=counts.rows[0]; return json(res,200,{updatedAt:new Date().toISOString(),stats:{...s,rate:Number(s.leads)?(Number(s.buyers)/Number(s.leads)*100).toFixed(1):"0.0"},leads:[],orders:[],automations:automations.rows,messages:[]});
  }
  if (req.method === "GET" && url.pathname === "/api/admin/email-center") {
    const [audience, deliveryStats, activity] = await Promise.all([
      query(`SELECT COUNT(*)::int all_contacts,COUNT(*) FILTER(WHERE NOT EXISTS(SELECT 1 FROM orders o WHERE o.lead_id=l.id AND o.status='paid'))::int leads,COUNT(*) FILTER(WHERE EXISTS(SELECT 1 FROM orders o WHERE o.lead_id=l.id AND o.status='paid'))::int buyers FROM leads l WHERE email<>''`),
      query(`SELECT COUNT(*) FILTER(WHERE email_status='sent')::int sent,COUNT(*) FILTER(WHERE email_status='failed')::int failed FROM orders`),
      query(`SELECT l.first_name,l.last_name,l.email recipient,'Your One Tap order is complete' subject,'transactional_email' channel,'Purchase welcome' automation_name,o.email_status status,o.updated_at sent_at,NULL::timestamptz first_opened_at,NULL::timestamptz last_opened_at,0::int open_count,'' error FROM orders o JOIN leads l ON l.id=o.lead_id WHERE o.email_status<>'' ORDER BY o.updated_at DESC LIMIT 100`)
    ]);
    const a=audience.rows[0],s=deliveryStats.rows[0]; return json(res,200,{configured:emailConfigured(),audiences:{all:Number(a.all_contacts),leads:Number(a.leads),buyers:Number(a.buyers)},stats:{scheduled:0,sent:Number(s.sent),opened:0,failed:Number(s.failed)},activity:activity.rows});
  }
  if (req.method === "POST" && url.pathname === "/api/admin/email-send") return json(res,501,{error:"Campaign email sending is not enabled for One Tap yet."});
  if (req.method === "GET" && url.pathname === "/api/admin/orders") {
    const range=reportRange(url), q=clean(url.searchParams.get("q"),100), values=[range.start,range.end,q], where=`o.updated_at >= $1 AND o.updated_at < $2 AND ($3='' OR CONCAT_WS(' ',l.first_name,l.last_name) ILIKE '%'||$3||'%' OR l.email ILIKE '%'||$3||'%' OR l.phone ILIKE '%'||$3||'%' OR o.product_name ILIKE '%'||$3||'%' OR o.transaction_id ILIKE '%'||$3||'%')`, total=Number((await query(`SELECT COUNT(*) total FROM orders o LEFT JOIN leads l ON l.id=o.lead_id WHERE ${where}`,values)).rows[0].total), p=pagination(url,total);
    const items=(await query(`SELECT o.*,l.first_name,l.last_name,l.email,l.phone FROM orders o LEFT JOIN leads l ON l.id=o.lead_id WHERE ${where} ORDER BY o.updated_at DESC LIMIT $4 OFFSET $5`,[...values,p.pageSize,p.offset])).rows;
    return json(res,200,{items,pagination:{page:p.page,pageSize:p.pageSize,total:p.total,pages:p.pages},range,query:q});
  }
  if (req.method === "GET" && url.pathname === "/api/admin/leads") {
    const q=clean(url.searchParams.get("q"),100), pageSize=Math.min(100,Math.max(10,Number(url.searchParams.get("pageSize"))||50)), where=`($1='' OR CONCAT_WS(' ',l.first_name,l.last_name) ILIKE '%'||$1||'%' OR l.email ILIKE '%'||$1||'%' OR l.phone ILIKE '%'||$1||'%')`, total=Number((await query(`SELECT COUNT(*) total FROM leads l WHERE ${where}`,[q])).rows[0].total), p=pagination(url,total,pageSize);
    const items=(await query(`SELECT l.*,CASE WHEN EXISTS(SELECT 1 FROM orders o WHERE o.lead_id=l.id AND o.status='paid') THEN 'customer' ELSE 'lead' END display_status,c1 utm_source,c2 utm_campaign,aff_id aid,c3 tid,source landing_page,FALSE email_consent,FALSE sms_consent FROM leads l WHERE ${where} ORDER BY l.created_at DESC LIMIT $2 OFFSET $3`,[q,p.pageSize,p.offset])).rows;
    return json(res,200,{items,locked:false,pagination:{page:p.page,pageSize:p.pageSize,total:p.total,pages:p.pages},query:q});
  }
  if (req.method === "POST" && url.pathname === "/api/admin/leads/unlock") return json(res,200,{ok:true});
  if (req.method === "POST" && url.pathname === "/api/admin/leads") {
    const input=leadInput(await body(req)); input.source="admin"; if(!input.email)return json(res,400,{error:"Email required"}); const lead=await upsertLead(input); return json(res,201,{ok:true,id:Number(lead.id)});
  }
  if (req.method === "GET" && url.pathname === "/api/admin/sales") {
    const q=clean(url.searchParams.get("q"),100), where=`($1='' OR CONCAT_WS(' ',l.first_name,l.last_name) ILIKE '%'||$1||'%' OR l.email ILIKE '%'||$1||'%' OR l.phone ILIKE '%'||$1||'%')`, total=Number((await query(`SELECT COUNT(DISTINCT l.id) total FROM leads l JOIN orders o ON o.lead_id=l.id AND o.status='paid' WHERE ${where}`,[q])).rows[0].total), p=pagination(url,total);
    const items=(await query(`SELECT l.id,l.first_name,l.last_name,l.email,l.phone,COUNT(o.id)::int purchase_count,STRING_AGG(DISTINCT o.product_name,', ') products,SUM(o.amount)::numeric gross_sales,SUM(o.refunded_amount)::numeric refund_amount,COUNT(*) FILTER(WHERE o.refunded_amount>0)::int refund_count,(SUM(o.amount)-SUM(o.refunded_amount))::numeric net_sales,MIN(o.updated_at) first_purchase_at,MAX(o.updated_at) last_purchase_at,COUNT(*) FILTER(WHERE o.amount>o.refunded_amount)::int refundable_count,FALSE contact_hidden FROM leads l JOIN orders o ON o.lead_id=l.id AND o.status='paid' WHERE ${where} GROUP BY l.id ORDER BY last_purchase_at DESC LIMIT $2 OFFSET $3`,[q,p.pageSize,p.offset])).rows;
    return json(res,200,{items,pagination:{page:p.page,pageSize:p.pageSize,total:p.total,pages:p.pages},query:q});
  }
  if (req.method === "GET" && url.pathname === "/api/admin/buyer-orders") { const leadId=Number(url.searchParams.get("leadId")); const items=(await query(`SELECT * FROM orders WHERE lead_id=$1 AND status='paid' ORDER BY updated_at DESC`,[leadId])).rows; return json(res,200,{items}); }
  if (req.method === "GET" && url.pathname === "/api/admin/buyer-member-stats") return json(res,200,{created:false,member:null,sessions:[]});
  if (req.method === "GET" && url.pathname === "/api/admin/traffic-spend") {
    const range=reportRange(url), params=[range.start,range.end], items=(await query(`SELECT * FROM traffic_spend WHERE spend_date >= $1::date AND spend_date < $2::date ORDER BY spend_date DESC,id DESC`,params)).rows, totalSpend=items.reduce((n,x)=>n+Number(x.amount),0), sales=(await query(`SELECT COALESCE(SUM(amount),0) gross,COALESCE(SUM(refunded_amount),0) refunds FROM orders WHERE status='paid' AND updated_at >= $1 AND updated_at < $2`,params)).rows[0], grossRevenue=Number(sales.gross), refunds=Number(sales.refunds), chargebacks=0;
    return json(res,200,{items,totalSpend,grossRevenue,refunds,chargebacks,profit:grossRevenue-refunds-chargebacks-totalSpend,refundItems:[],chargebackItems:[]});
  }
  if (req.method === "POST" && url.pathname === "/api/admin/traffic-spend") { const x=await body(req); await query(`INSERT INTO traffic_spend(spend_date,amount,clicks,impressions,source,notes) VALUES($1,$2,$3,$4,$5,$6)`,[x.spend_date,Number(x.amount)||0,Number(x.clicks)||0,Number(x.impressions)||0,clean(x.source,100),clean(x.notes,500)]); return json(res,201,{ok:true}); }
  const spendMatch=url.pathname.match(/^\/api\/admin\/traffic-spend\/(\d+)$/);
  if (spendMatch && req.method === "PUT") { const x=await body(req); await query(`UPDATE traffic_spend SET spend_date=$1,amount=$2,clicks=$3,impressions=$4,source=$5,notes=$6,updated_at=NOW() WHERE id=$7`,[x.spend_date,Number(x.amount)||0,Number(x.clicks)||0,Number(x.impressions)||0,clean(x.source,100),clean(x.notes,500),Number(spendMatch[1])]); return json(res,200,{ok:true}); }
  if (spendMatch && req.method === "DELETE") { await query(`DELETE FROM traffic_spend WHERE id=$1`,[Number(spendMatch[1])]); return json(res,200,{ok:true}); }
  if (req.method === "POST" && url.pathname === "/api/admin/automations") { const x=await body(req); await query(`INSERT INTO automations(name,channel,delay_minutes,subject,message,enabled,trigger_event) VALUES($1,$2,$3,$4,$5,$6,$7)`,[clean(x.name,120),clean(x.channel,20),Number(x.delay_minutes)||0,clean(x.subject,200),clean(x.message,2000),Boolean(x.enabled),clean(x.trigger_event,30)||"opt_in"]); return json(res,201,{ok:true}); }
  if (req.method === "POST" && url.pathname === "/api/admin/refunds") return json(res,501,{error:"Refund processing is not enabled from this dashboard yet."});
  if (req.method === "GET" && url.pathname === "/api/admin/leads/export") {
    const rows=(await query(`SELECT l.*,CASE WHEN EXISTS(SELECT 1 FROM orders o WHERE o.lead_id=l.id AND o.status='paid') THEN 'customer' ELSE 'lead' END status FROM leads l ORDER BY created_at DESC`)).rows, columns=[["First Name","first_name"],["Last Name","last_name"],["Email","email"],["Phone","phone"],["Status","status"],["Source","source"],["Affiliate","aff_id"],["C1","c1"],["C2","c2"],["C3","c3"],["C4","c4"],["C5","c5"],["Created","created_at"]], csv='\uFEFF'+[columns.map(x=>csvCell(x[0])).join(','),...rows.map(row=>columns.map(x=>csvCell(row[x[1]])).join(','))].join('\r\n'); res.writeHead(200,{"content-type":"text/csv; charset=utf-8","content-disposition":`attachment; filename="onetap-leads.csv"`}); return res.end(csv);
  }
  if (req.method === "GET" && url.pathname === "/api/admin/sales/export") {
    const rows=(await query(`SELECT l.first_name,l.last_name,l.email,l.phone,COUNT(o.id) purchase_count,STRING_AGG(DISTINCT o.product_name,', ') products,SUM(o.amount) gross_sales,SUM(o.refunded_amount) refunds,SUM(o.amount-o.refunded_amount) net_sales,MAX(o.updated_at) last_purchase FROM leads l JOIN orders o ON o.lead_id=l.id AND o.status='paid' GROUP BY l.id ORDER BY last_purchase DESC`)).rows, columns=[["First Name","first_name"],["Last Name","last_name"],["Email","email"],["Phone","phone"],["Purchases","purchase_count"],["Products","products"],["Gross Sales","gross_sales"],["Refunds","refunds"],["Net Sales","net_sales"],["Last Purchase","last_purchase"]], csv='\uFEFF'+[columns.map(x=>csvCell(x[0])).join(','),...rows.map(row=>columns.map(x=>csvCell(row[x[1]])).join(','))].join('\r\n'); res.writeHead(200,{"content-type":"text/csv; charset=utf-8","content-disposition":`attachment; filename="onetap-buyers.csv"`}); return res.end(csv);
  }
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
