import express from "express";
import multer from "multer";
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { createHmac, timingSafeEqual, randomUUID } from "node:crypto";

const app = express();
const PORT = Number(process.env.PORT || 10000);
const ALLOWED_ORIGINS = new Set(
  (process.env.SITE_ORIGINS || "https://harman44491-maker.github.io,https://mahadev-image-pdf-tools.onrender.com")
    .split(",").map(origin => origin.trim()).filter(Boolean)
);
const SUPABASE_URL = process.env.SUPABASE_URL;
// New Supabase API keys are preferred. Legacy names remain supported during migration.
const SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;
const RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID;
const RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET;
const supabaseAdmin = SUPABASE_URL && SUPABASE_SECRET_KEY
  ? createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
    })
  : null;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1 }
});

app.disable("x-powered-by");
app.use(express.json({ limit: "100kb" }));
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (!origin || ALLOWED_ORIGINS.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin || [...ALLOWED_ORIGINS][0]);
  }
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Admin-Token");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

function requireSupabase(res) {
  if (!supabaseAdmin || !SUPABASE_PUBLISHABLE_KEY) {
    res.status(503).json({ error: "Account and wallet services are not configured on the server." });
    return false;
  }
  return true;
}

async function authenticatedUser(req, res) {
  if (!requireSupabase(res)) return null;
  const token = req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
  if (!token) {
    res.status(401).json({ error: "Please sign in to continue." });
    return null;
  }
  const { data, error } = await supabaseAdmin.auth.getUser(token);
  if (error || !data.user) {
    res.status(401).json({ error: "Your session has expired. Please sign in again." });
    return null;
  }
  return data.user;
}

function publicProfile(profile) {
  if (!profile) return null;
  const { id, email, phone, first_name, last_name, address, city, state, country, pincode, balance_paise } = profile;
  return { id, email, phone, first_name, last_name, address, city, state, country, pincode, balance_paise };
}

app.get("/api/config", (_req, res) => {
  res.json({
    // `configured` covers admin-only features (wallet, profile, billing).
    configured: Boolean(supabaseAdmin && SUPABASE_PUBLISHABLE_KEY),
    // `authConfigured` covers sign-in, which only needs the public keys.
    authConfigured: Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY),
    supabaseUrl: SUPABASE_URL || null,
    // Keep the legacy response field so existing frontends continue to work.
    supabaseAnonKey: SUPABASE_PUBLISHABLE_KEY || null,
    supabasePublishableKey: SUPABASE_PUBLISHABLE_KEY || null,
    supabaseSecretKeyConfigured: Boolean(SUPABASE_SECRET_KEY),
    razorpayKeyId: RAZORPAY_KEY_ID || null
  });
});

// ---------- Persistent total visitor counter (Supabase Storage, no SQL setup) ----------
// Total is stored in a JSON object in Supabase Storage, so it survives daily
// restarts and redeploys. Local traffic.json is only a fallback.
const TRAFFIC_BUCKET = "site-data";
const TRAFFIC_OBJECT = "traffic.json";
const TRAFFIC_FILE = path.join(process.cwd(), "traffic.json");
let bucketReady = false;

function todayKey() {
  return new Date().toISOString().slice(0, 10); // UTC YYYY-MM-DD
}
let fileTraffic = { total: 0, paths: {}, daily: {} };
let lastKnownTotal = 0;
try {
  const raw = JSON.parse(fs.readFileSync(TRAFFIC_FILE, "utf8"));
  if (raw && typeof raw === "object") {
    fileTraffic = {
      total: Math.max(0, Number(raw.total || 0)),
      paths: raw.paths && typeof raw.paths === "object" ? raw.paths : {},
      daily: raw.daily && typeof raw.daily === "object" ? raw.daily : {}
    };
    lastKnownTotal = fileTraffic.total;
  }
} catch (_) {}

function normalizePath(p) {
  const s = String(p || "/");
  return (s.startsWith("/") ? s : "/" + s).slice(0, 120).replace(/[^\w\-./?=&%]/g, "");
}
function persistLocal() {
  try { fs.writeFileSync(TRAFFIC_FILE, JSON.stringify(fileTraffic)); } catch (_) {}
}
function safeTraffic(obj) {
  const total = Math.max(0, Number(obj?.total || 0));
  return {
    total,
    paths: obj?.paths && typeof obj.paths === "object" ? obj.paths : {},
    daily: obj?.daily && typeof obj.daily === "object" ? obj.daily : {}
  };
}
function mergeTraffic(a, b) {
  // Never let counters go backwards on transient storage failures/restarts.
  const A = safeTraffic(a), B = safeTraffic(b);
  const daily = { ...A.daily };
  for (const [k, v] of Object.entries(B.daily)) daily[k] = Math.max(Number(daily[k] || 0), Number(v || 0));
  const paths = { ...A.paths };
  for (const [k, v] of Object.entries(B.paths)) paths[k] = Math.max(Number(paths[k] || 0), Number(v || 0));
  const total = Math.max(A.total, B.total, lastKnownTotal);
  return { total, paths, daily };
}

async function ensureBucket() {
  if (!supabaseAdmin || bucketReady) return;
  try {
    const { data, error } = await supabaseAdmin.storage.getBucket(TRAFFIC_BUCKET);
    if (error || !data) await supabaseAdmin.storage.createBucket(TRAFFIC_BUCKET, { public: false });
    bucketReady = true;
  } catch (_) {}
}
async function readRemote() {
  if (!supabaseAdmin) return null;
  await ensureBucket();
  try {
    const { data, error } = await supabaseAdmin.storage.from(TRAFFIC_BUCKET).download(TRAFFIC_OBJECT);
    if (error || !data) return null;
    const obj = JSON.parse(await data.text());
    return Number.isFinite(Number(obj?.total)) ? safeTraffic(obj) : null;
  } catch (_) { return null; }
}
async function writeRemote(obj) {
  if (!supabaseAdmin) return false;
  await ensureBucket();
  try {
    const { error } = await supabaseAdmin.storage.from(TRAFFIC_BUCKET)
      .upload(TRAFFIC_OBJECT, Buffer.from(JSON.stringify(obj), "utf8"), { upsert: true, contentType: "application/json" });
    return !error;
  } catch (_) { return false; }
}

async function recordVisit(p) {
  const remote = await readRemote();
  const base = mergeTraffic(fileTraffic, remote || { total: 0, paths: {}, daily: {} });
  const day = todayKey();
  const total = Math.max(base.total, lastKnownTotal) + 1;
  const paths = { ...base.paths };
  const daily = { ...base.daily };
  paths[p] = (Number(paths[p] || 0) + 1);
  daily[day] = (Number(daily[day] || 0) + 1);
  fileTraffic = { total, paths, daily };
  lastKnownTotal = Math.max(lastKnownTotal, total);
  persistLocal();
  const ok = await writeRemote(fileTraffic);
  // If remote write failed, keep local; next read will merge and not go below lastKnownTotal.
  return ok ? "supabase-storage" : "file";
}

async function getTraffic() {
  const remote = await readRemote();
  const src = mergeTraffic(fileTraffic, remote || { total: 0, paths: {}, daily: {} });
  fileTraffic = src;
  lastKnownTotal = Math.max(lastKnownTotal, src.total);
  persistLocal();
  const day = todayKey();
  return {
    total: Number(src.total || 0),
    today: Number(src.daily?.[day] || 0),
    paths: src.paths || {},
    source: remote ? "supabase-storage" : "file"
  };
}

app.post("/api/traffic", async (req, res) => {
  try {
    const source = await recordVisit(normalizePath(req.body?.path));
    const stats = await getTraffic();
    res.json({ ok: true, source, total: stats.total, today: stats.today });
  } catch (error) {
    res.status(500).json({ error: error.message || "Could not record visit." });
  }
});

app.get("/api/traffic", async (_req, res) => {
  try { res.json(await getTraffic()); }
  catch (error) { res.status(500).json({ error: error.message || "Could not load traffic." }); }
});

app.get("/api/me", async (req, res) => {
  try {
    const user = await authenticatedUser(req, res);
    if (!user) return;
    const { data, error } = await supabaseAdmin.from("profiles").select("*").eq("id", user.id).maybeSingle();
    if (error) throw error;
    const profile = data || {
      id: user.id, email: user.email || null, phone: user.phone || null,
      first_name: "", last_name: "", address: "", city: "", state: "", country: "", pincode: "", balance_paise: 0
    };
    const { data: ledger, error: ledgerError } = await supabaseAdmin.from("credit_ledger")
      .select("id, entry_type, amount_paise, service, pages, created_at")
      .eq("user_id", user.id).order("created_at", { ascending: false }).limit(50);
    if (ledgerError) throw ledgerError;
    res.json({ profile: publicProfile(profile), ledger: ledger || [] });
  } catch (error) {
    res.status(500).json({ error: error.message || "Could not load your account." });
  }
});

app.put("/api/profile", async (req, res) => {
  try {
    const user = await authenticatedUser(req, res);
    if (!user) return;
    const fields = ["first_name", "last_name", "address", "city", "state", "country", "pincode"];
    const profile = {};
    for (const field of fields) profile[field] = String(req.body?.[field] || "").trim().slice(0, 180);
    if (fields.some(field => !profile[field])) {
      return res.status(400).json({ error: "Please complete all name and address fields." });
    }
    if (!/^[\p{L}\p{N}\s-]{3,12}$/u.test(profile.pincode)) {
      return res.status(400).json({ error: "Please enter a valid postal or PIN code." });
    }
    const { data, error } = await supabaseAdmin.from("profiles")
      .upsert({ id: user.id, email: user.email || null, phone: user.phone || null, ...profile }, { onConflict: "id" })
      .select("*").single();
    if (error) throw error;
    res.json({ profile: publicProfile(data) });
  } catch (error) {
    res.status(500).json({ error: error.message || "Could not save your profile." });
  }
});

app.get("/api/billing/authorize", async (req, res) => {
  try {
    const user = await authenticatedUser(req, res);
    if (!user) return;
    const service = String(req.query.service || "");
    if (service !== "pdf_editor") return res.status(400).json({ error: "Unknown paid service." });
    const { data: profile, error } = await supabaseAdmin.from("profiles").select("balance_paise, first_name, last_name, address, city, state, country, pincode")
      .eq("id", user.id).maybeSingle();
    if (error) throw error;
    if (!profile || ["first_name", "last_name", "address", "city", "state", "country", "pincode"].some(key => !profile[key])) {
      return res.status(409).json({ error: "Please complete your account profile before using paid tools.", code: "PROFILE_REQUIRED" });
    }
    if (Number(profile.balance_paise || 0) < 1000) {
      return res.status(402).json({ error: "PDF Editor costs ₹10. Add credits to continue.", code: "INSUFFICIENT_CREDITS" });
    }
    res.json({ authorized: true, balance_paise: profile.balance_paise });
  } catch (error) {
    res.status(500).json({ error: error.message || "Could not verify your balance." });
  }
});

app.post("/api/billing/consume", async (req, res) => {
  try {
    const user = await authenticatedUser(req, res);
    if (!user) return;
    const service = String(req.body?.service || "");
    const pages = Number(req.body?.pages);
    const operationId = String(req.body?.operation_id || "");
    const validUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(operationId);
    if (!validUuid || !Number.isInteger(pages) || pages < 1 || pages > 1000 ||
      !["watermark", "pdf_editor"].includes(service) || (service === "pdf_editor" && pages !== 1)) {
      return res.status(400).json({ error: "Invalid service charge request." });
    }
    const { data: result, error } = await supabaseAdmin.rpc("consume_credits", {
      p_user_id: user.id, p_operation_id: operationId, p_service: service, p_pages: pages
    });
    if (error) {
      if (error.message.includes("insufficient_credits")) {
        return res.status(402).json({ error: "Not enough credits for this service. Please add credits.", code: "INSUFFICIENT_CREDITS" });
      }
      if (error.message.includes("profile_required")) {
        return res.status(409).json({ error: "Please complete your account profile before using paid tools.", code: "PROFILE_REQUIRED" });
      }
      throw error;
    }
    res.json({ operation_id: operationId, charged_paise: result.charged_paise, balance_paise: result.balance_paise });
  } catch (error) {
    res.status(500).json({ error: error.message || "Could not charge your wallet." });
  }
});

app.post("/api/billing/refund", async (req, res) => {
  try {
    const user = await authenticatedUser(req, res);
    if (!user) return;
    const operationId = String(req.body?.operation_id || "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(operationId)) {
      return res.status(400).json({ error: "Invalid service operation." });
    }
    const { data, error } = await supabaseAdmin.rpc("refund_credits", {
      p_user_id: user.id, p_operation_id: operationId
    });
    if (error) throw error;
    res.json({ refunded: data.refunded, balance_paise: data.balance_paise });
  } catch (error) {
    res.status(500).json({ error: error.message || "Could not return service credits." });
  }
});

app.get("/api/wallet", async (req, res) => {
  try {
    const user = await authenticatedUser(req, res);
    if (!user) return;
    const { data: profile, error } = await supabaseAdmin.from("profiles").select("balance_paise").eq("id", user.id).maybeSingle();
    if (error) throw error;
    res.json({ balance_paise: profile?.balance_paise || 0 });
  } catch (error) {
    res.status(500).json({ error: error.message || "Could not load your balance." });
  }
});

app.post("/api/payments/order", async (req, res) => {
  try {
    const user = await authenticatedUser(req, res);
    if (!user) return;
    if (!RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET) {
      return res.status(503).json({ error: "Payments are not configured on the server yet." });
    }
    const amountRupees = Number(req.body?.amount_rupees);
    if (!Number.isInteger(amountRupees) || amountRupees < 10 || amountRupees > 100000) {
      return res.status(400).json({ error: "Add an amount between ₹10 and ₹1,00,000." });
    }
    const amountPaise = amountRupees * 100;
    const receipt = randomUUID();
    const upstream = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: {
        Authorization: "Basic " + Buffer.from(RAZORPAY_KEY_ID + ":" + RAZORPAY_KEY_SECRET).toString("base64"),
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ amount: amountPaise, currency: "INR", receipt, notes: { user_id: user.id } })
    });
    const order = await upstream.json().catch(() => ({}));
    if (!upstream.ok || !order.id) {
      return res.status(502).json({ error: order.error?.description || "Payment provider could not create an order." });
    }
    const { error } = await supabaseAdmin.from("payment_orders").insert({
      id: order.id, user_id: user.id, amount_paise: amountPaise, status: "created"
    });
    if (error) throw error;
    res.json({ order_id: order.id, amount: amountPaise, currency: "INR", key_id: RAZORPAY_KEY_ID });
  } catch (error) {
    res.status(500).json({ error: error.message || "Could not start payment." });
  }
});

app.post("/api/payments/verify", async (req, res) => {
  try {
    const user = await authenticatedUser(req, res);
    if (!user) return;
    if (!RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET) {
      return res.status(503).json({ error: "Payments are not configured on the server yet." });
    }
    const orderId = String(req.body?.razorpay_order_id || "");
    const paymentId = String(req.body?.razorpay_payment_id || "");
    const signature = String(req.body?.razorpay_signature || "");
    if (!orderId || !paymentId || !/^[a-f0-9]{64}$/i.test(signature)) {
      return res.status(400).json({ error: "Invalid payment verification details." });
    }
    const { data: order, error: orderError } = await supabaseAdmin.from("payment_orders")
      .select("id, amount_paise, status").eq("id", orderId).eq("user_id", user.id).maybeSingle();
    if (orderError) throw orderError;
    if (!order) return res.status(404).json({ error: "Payment order was not found." });
    const expected = createHmac("sha256", RAZORPAY_KEY_SECRET).update(orderId + "|" + paymentId).digest();
    const provided = Buffer.from(signature, "hex");
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      return res.status(400).json({ error: "Payment signature is invalid." });
    }
    const paymentResponse = await fetch("https://api.razorpay.com/v1/payments/" + encodeURIComponent(paymentId), {
      headers: { Authorization: "Basic " + Buffer.from(RAZORPAY_KEY_ID + ":" + RAZORPAY_KEY_SECRET).toString("base64") }
    });
    const payment = await paymentResponse.json().catch(() => ({}));
    if (!paymentResponse.ok || payment.order_id !== orderId || payment.amount !== order.amount_paise || payment.currency !== "INR") {
      return res.status(400).json({ error: "Payment details do not match this order." });
    }
    if (payment.status !== "captured") {
      return res.status(409).json({ error: "Payment is not captured yet. Please check the payment status before retrying." });
    }
    const { error: updateError } = await supabaseAdmin.from("payment_orders")
      .update({ status: "captured", payment_id: paymentId }).eq("id", orderId).eq("user_id", user.id);
    if (updateError) throw updateError;
    const { data: balance, error } = await supabaseAdmin.rpc("credit_payment", {
      p_user_id: user.id, p_payment_id: paymentId, p_amount_paise: order.amount_paise
    });
    if (error) throw error;
    res.json({ credited_paise: order.amount_paise, balance_paise: balance });
  } catch (error) {
    res.status(500).json({ error: error.message || "Could not verify payment." });
  }
});

// ---------------------------------------------------------------------------
// Admin dashboard API (password-protected, service-role data only on backend)
// ---------------------------------------------------------------------------
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const ADMIN_SESSION_SECONDS = 8 * 60 * 60;

function adminSessionToken() {
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() + ADMIN_SESSION_SECONDS * 1000 })).toString("base64url");
  const signature = createHmac("sha256", ADMIN_PASSWORD).update(payload).digest("base64url");
  return payload + "." + signature;
}

function requireAdmin(req, res, next) {
  if (!ADMIN_PASSWORD) {
    return res.status(503).json({ error: "Admin access is not configured on the server." });
  }
  const header = String(req.headers["x-admin-token"] || "");
  const bearer = String(req.headers.authorization || "").match(/^Bearer (.+)$/i)?.[1] || "";
  const token = header || bearer;
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return res.status(401).json({ error: "Admin sign-in required." });
  const expected = createHmac("sha256", ADMIN_PASSWORD).update(payload).digest("base64url");
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return res.status(401).json({ error: "Invalid admin session. Please sign in again." });
  }
  let claims;
  try { claims = JSON.parse(Buffer.from(payload, "base64url").toString()); } catch {
    return res.status(401).json({ error: "Invalid admin session. Please sign in again." });
  }
  if (!claims.exp || claims.exp < Date.now()) {
    return res.status(401).json({ error: "Admin session expired. Please sign in again." });
  }
  next();
}

app.post("/api/admin/login", (req, res) => {
  if (!ADMIN_PASSWORD) return res.status(503).json({ error: "Admin access is not configured on the server." });
  const supplied = Buffer.from(String(req.body?.password || ""));
  const expected = Buffer.from(ADMIN_PASSWORD);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return res.status(401).json({ error: "Incorrect admin password." });
  }
  res.json({ token: adminSessionToken(), expiresIn: ADMIN_SESSION_SECONDS });
});

app.get("/api/admin/overview", requireAdmin, async (_req, res) => {
  try {
    const [{ count: userCount }, { data: profiles }, { data: ledger }, { data: orders }] = await Promise.all([
      supabaseAdmin.from("profiles").select("id", { count: "exact", head: true }),
      supabaseAdmin.from("profiles").select("id, balance_paise, created_at"),
      supabaseAdmin.from("credit_ledger").select("id, user_id, entry_type, amount_paise, service, pages, created_at").order("created_at", { ascending: false }).limit(5000),
      supabaseAdmin.from("payment_orders").select("id, user_id, amount_paise, status, created_at").order("created_at", { ascending: false }).limit(5000)
    ]);
    const rows = ledger || [];
    const orderRows = orders || [];
    const sum = rows.filter(r => r.entry_type === "topup" && !String(r.service || "").startsWith("admin_adjust:"))
      .reduce((n, r) => n + Number(r.amount_paise || 0), 0);
    const usage = rows.filter(r => r.entry_type === "usage").reduce((n, r) => n + Math.abs(Number(r.amount_paise || 0)), 0);
    const refunds = rows.filter(r => r.entry_type === "refund").reduce((n, r) => n + Math.abs(Number(r.amount_paise || 0)), 0);
    const today = new Date().toISOString().slice(0, 10);
    res.json({
      users: userCount || 0,
      balancePaise: (profiles || []).reduce((n, p) => n + Number(p.balance_paise || 0), 0),
      paymentsPaise: sum,
      usagePaise: usage,
      refundPaise: refunds,
      orders: orderRows.length,
      capturedOrders: orderRows.filter(o => o.status === "captured").length,
      todaySignups: (profiles || []).filter(p => String(p.created_at || "").startsWith(today)).length,
      monthly: rows.reduce((acc, r) => {
        const key = String(r.created_at || "").slice(0, 7);
        if (!key) return acc;
        if (!acc[key]) acc[key] = { topup: 0, usage: 0 };
        const amount = Number(r.amount_paise || 0);
        if (r.entry_type === "topup") acc[key].topup += amount;
        if (r.entry_type === "usage") acc[key].usage += Math.abs(amount);
        return acc;
      }, {})
    });
  } catch (error) {
    res.status(500).json({ error: error.message || "Could not load the overview." });
  }
});

app.get("/api/admin/users", requireAdmin, async (req, res) => {
  try {
    const search = String(req.query.search || "").trim().toLowerCase().slice(0, 120);
    const [{ data: profiles, error }, usersResult] = await Promise.all([
      supabaseAdmin.from("profiles").select("*").order("created_at", { ascending: false }).limit(1000),
      supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 }).catch(() => ({ data: { users: [] } }))
    ]);
    if (error) throw error;
    const authMap = new Map((usersResult?.data?.users || []).map(u => [u.id, u]));
    let rows = (profiles || []).map(p => {
      const auth = authMap.get(p.id);
      return publicProfile(p) && {
        ...publicProfile(p),
        created_at: p.created_at,
        last_sign_in_at: auth?.last_sign_in_at || null,
        email_confirmed_at: auth?.email_confirmed_at || null
      };
    });
    if (search) rows = rows.filter(u => [u.email, u.phone, u.first_name, u.last_name, u.id]
      .some(v => String(v || "").toLowerCase().includes(search)));
    res.json({ users: rows, total: rows.length });
  } catch (error) {
    res.status(500).json({ error: error.message || "Could not load users." });
  }
});

app.get("/api/admin/ledger", requireAdmin, async (req, res) => {
  try {
    const search = String(req.query.search || "").trim().toLowerCase().slice(0, 120);
    const [{ data: rows, error }, { data: profiles }] = await Promise.all([
      supabaseAdmin.from("credit_ledger").select("*").order("created_at", { ascending: false }).limit(1000),
      supabaseAdmin.from("profiles").select("id, email, first_name, last_name")
    ]);
    if (error) throw error;
    const map = new Map((profiles || []).map(p => [p.id, p]));
    let items = (rows || []).map(r => ({
      ...r,
      user_email: map.get(r.user_id)?.email || null,
      user_name: [map.get(r.user_id)?.first_name, map.get(r.user_id)?.last_name].filter(Boolean).join(" ") || null
    }));
    if (search) items = items.filter(r => [r.user_email, r.user_name, r.user_id, r.payment_id, r.service]
      .some(v => String(v || "").toLowerCase().includes(search)));
    res.json({ ledger: items, total: items.length });
  } catch (error) {
    res.status(500).json({ error: error.message || "Could not load the ledger." });
  }
});

app.get("/api/admin/orders", requireAdmin, async (req, res) => {
  try {
    const search = String(req.query.search || "").trim().toLowerCase().slice(0, 120);
    const [{ data: rows, error }, { data: profiles }] = await Promise.all([
      supabaseAdmin.from("payment_orders").select("*").order("created_at", { ascending: false }).limit(1000),
      supabaseAdmin.from("profiles").select("id, email, first_name, last_name")
    ]);
    if (error) throw error;
    const map = new Map((profiles || []).map(p => [p.id, p]));
    let items = (rows || []).map(r => ({
      ...r,
      user_email: map.get(r.user_id)?.email || null,
      user_name: [map.get(r.user_id)?.first_name, map.get(r.user_id)?.last_name].filter(Boolean).join(" ") || null
    }));
    if (search) items = items.filter(r => [r.user_email, r.user_name, r.id, r.payment_id, r.status]
      .some(v => String(v || "").toLowerCase().includes(search)));
    res.json({ orders: items, total: items.length });
  } catch (error) {
    res.status(500).json({ error: error.message || "Could not load orders." });
  }
});

app.post("/api/admin/adjust", requireAdmin, async (req, res) => {
  try {
    const userId = String(req.body?.user_id || "");
    const amount = Number(req.body?.amount_paise);
    const reason = String(req.body?.reason || "").trim().slice(0, 180);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
      return res.status(400).json({ error: "Invalid user." });
    }
    if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 10000000) {
      return res.status(400).json({ error: "Enter an amount between -₹1,00,000 and ₹1,00,000 (in paise)." });
    }
    if (reason.length < 3) return res.status(400).json({ error: "Add a reason (at least 3 characters)." });
    const { data, error } = await supabaseAdmin.rpc("admin_adjust_credits", {
      p_user_id: userId, p_amount: amount, p_reason: reason
    });
    if (!error) return res.json({ balance_paise: data });
    if (!/does not exist|not found|function/i.test(error.message || "")) {
      if (error.message.includes("insufficient_credits")) return res.status(402).json({ error: "That user does not have enough balance." });
      if (error.message.includes("profile_required")) return res.status(404).json({ error: "User profile not found." });
      return res.status(400).json({ error: error.message });
    }

    // Fallback for projects where admin_adjust_credits() has not been installed yet.
    const { data: profile, error: profileError } = await supabaseAdmin.from("profiles")
      .select("balance_paise").eq("id", userId).maybeSingle();
    if (profileError) throw profileError;
    if (!profile) return res.status(404).json({ error: "User profile not found." });
    const nextBalance = Number(profile.balance_paise || 0) + amount;
    if (nextBalance < 0) return res.status(402).json({ error: "That user does not have enough balance." });
    const { error: ledgerError } = await supabaseAdmin.from("credit_ledger").insert({
      user_id: userId,
      entry_type: amount > 0 ? "topup" : "usage",
      amount_paise: amount,
      service: "admin_adjust:" + reason
    });
    if (ledgerError) throw ledgerError;
    const { data: updated, error: updateError } = await supabaseAdmin.from("profiles")
      .update({ balance_paise: nextBalance, updated_at: new Date().toISOString() })
      .eq("id", userId).select("balance_paise").single();
    if (updateError) throw updateError;
    res.json({ balance_paise: updated.balance_paise });
  } catch (error) {
    res.status(500).json({ error: error.message || "Could not adjust the balance." });
  }
});

const requestTimes = new Map();
function rateLimit(req, res, next) {
  const now = Date.now();
  const key = req.ip || req.socket.remoteAddress || "unknown";
  const recent = (requestTimes.get(key) || []).filter(t => now - t < 10 * 60 * 1000);
  if (recent.length >= 4) {
    return res.status(429).json({ error: "Too many AI edits. Please wait 10 minutes before trying again." });
  }
  recent.push(now);
  requestTimes.set(key, recent);
  next();
}

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "studio-ai-backend" });
});

app.get("/api/studio-photo/status", (_req, res) => {
  res.json({
    available: Boolean(process.env.OPENAI_API_KEY),
    provider: "OpenAI Images API",
    model: process.env.OPENAI_IMAGE_MODEL || "gpt-image-2.6-sunburst"
  });
});

app.post("/api/studio-photo", rateLimit, upload.single("image"), async (req, res) => {
  try {
    if (!process.env.OPENAI_API_KEY) {
      return res.status(503).json({
        error: "AI Studio Pro is not configured yet. Add OPENAI_API_KEY to the Render backend environment variables. Browser Fast is available meanwhile."
      });
    }

    if (!req.file) return res.status(400).json({ error: "Please upload a JPG, PNG or WEBP photo." });
    const allowed = new Set(["image/jpeg", "image/png", "image/webp"]);
    if (!allowed.has(req.file.mimetype)) {
      return res.status(415).json({ error: "Only JPG, PNG and WEBP photos are supported." });
    }

    const frame = String(req.body.frame || "Reference Style (1232 × 1277)").slice(0, 100);
    const quality = String(req.body.quality || "High Resolution – 2×").slice(0, 80);
    const enhance = req.body.enhance !== "false";
    const background = String(req.body.background || "white").slice(0, 40);
    const look = String(req.body.look || "natural").slice(0, 40);
    const rawColor = String(req.body.backgroundColor || "#ffffff").slice(0, 10);
    const customColor = /^#[0-9a-f]{6}$/i.test(rawColor) ? rawColor : "#ffffff";

    const backgroundInstructions = {
      white: "Replace the entire original background with a perfectly clean, evenly lit, pure white (#FFFFFF) seamless studio background.",
      softwhite: "Replace the entire original background with a very light soft studio white gradient (#FFFFFF centre to #F1F5F9 edges), clean and even.",
      blue: "Replace the entire original background with a smooth light passport-blue seamless background (#EAF2FF), clean and even.",
      grey: "Replace the entire original background with a smooth neutral light grey seamless background (#F1F5F9), clean and even.",
      custom: "Replace the entire original background with a perfectly clean seamless background of exactly this colour: " + customColor + "."
    };
    const lookInstructions = {
      natural: "Keep completely natural colours and realistic photographic detail. No stylisation.",
      studio: "Apply a bright professional studio-glow look with soft balanced light and subtle clarity, still completely realistic.",
      soft: "Apply a gentle flattering portrait look with very soft skin smoothing that preserves natural skin texture. No heavy beauty filter.",
      crisp: "Apply a crisp, high-detail, slightly higher-contrast editorial look with sharp photographic detail.",
      warm: "Apply a warm classic tone with slightly warmer highlights and gentle contrast, natural skin colour.",
      cool: "Apply a cool professional tone with clean neutral-cool highlights, natural skin colour."
    };

    const prompt = [
      "Edit the uploaded portrait photo into a realistic professional studio/passport-style portrait.",
      "IDENTITY PRESERVATION IS THE HIGHEST PRIORITY: keep the exact same person, recognizable facial identity, facial geometry, eyes, nose, mouth, expression, skin tone, age appearance, pose, camera angle and clothing. Do not beautify, reshape, slim, age, de-age, or replace the face or body.",
      backgroundInstructions[background] || backgroundInstructions.white,
      "Remove the old background with a precise professional cutout. The contour around hair strands and clothing must be perfectly clean: absolutely no white, grey or coloured halo, no leftover background fragments, no jagged edge marks, no fringe streaks. Preserve fine natural hair strands and the natural hairline.",
      "Neatly groom only obvious stray flyaway hairs around the outer hair silhouette. Create a tidy, natural, softly rounded crown and clean lower hair outline while preserving the original hairstyle, hair length, parting, texture, density, color and natural hairline. Do not invent bangs, add hair, remove substantial hair, or make the hairstyle artificial.",
      "Preserve natural skin texture and realistic detail. Keep clothing and all visible accessories unchanged. Use balanced, soft, neutral studio lighting and crisp photographic detail.",
      lookInstructions[look] || lookInstructions.natural,
      "Do not add text, borders, watermarks, props, jewelry, makeup, or decorative effects.",
      "Requested frame: " + frame + ". Requested output quality: " + quality + ".",
      enhance ? "Apply only subtle professional exposure and clarity correction; keep natural colors." : "Do not apply extra beauty, exposure, or sharpening effects.",
      "This is a faithful photo edit, not a new person or a stylized reinterpretation."
    ].join("\n");

    const form = new FormData();
    form.append("model", process.env.OPENAI_IMAGE_MODEL || "gpt-image-2.6-sunburst");
    form.append("prompt", prompt);
    form.append("quality", "high");
    form.append("size", "auto");
    form.append("output_format", "png");
    form.append("image[]", new Blob([req.file.buffer], { type: req.file.mimetype }), req.file.originalname || "portrait.jpg");

    const upstream = await fetch("https://api.openai.com/v1/images/edits", {
      method: "POST",
      headers: { Authorization: "Bearer " + process.env.OPENAI_API_KEY },
      body: form,
      signal: AbortSignal.timeout(180000)
    });

    const payload = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      const message = payload?.error?.message || "The image editing provider rejected the request.";
      return res.status(upstream.status === 429 ? 429 : 502).json({ error: message });
    }

    const encoded = payload?.data?.[0]?.b64_json;
    if (!encoded) return res.status(502).json({ error: "The AI provider returned no edited image." });
    const imageBuffer = Buffer.from(encoded, "base64");
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Content-Length", imageBuffer.length);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Studio-Engine", "generative-ai");
    return res.status(200).send(imageBuffer);
  } catch (error) {
    const message = error?.name === "TimeoutError"
      ? "AI editing took too long. Please try again with a smaller photo."
      : (error?.message || "AI Studio Pro failed.");
    return res.status(500).json({ error: message });
  }
});

app.use((error, _req, res, _next) => {
  if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({ error: "Photo is too large. Please use an image smaller than 15 MB." });
  }
  return res.status(400).json({ error: error?.message || "Invalid upload." });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("Studio AI backend listening on port " + PORT);
});
