require("dotenv").config();
const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const cron = require("node-cron");
const { DatabaseSync } = require("node:sqlite");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const dataDir = path.dirname(path.resolve(process.env.DB_FILE || "./data/bodyline.db"));
fs.mkdirSync(dataDir, { recursive: true });
const db = new DatabaseSync(path.resolve(process.env.DB_FILE || "./data/bodyline.db"));
db.exec("PRAGMA journal_mode = WAL;");
db.exec(`
CREATE TABLE IF NOT EXISTS members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT DEFAULT '',
  plan TEXT NOT NULL DEFAULT '1 month',
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  fee REAL NOT NULL DEFAULT 0,
  payment_status TEXT NOT NULL DEFAULT 'Paid',
  notes TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS renewals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL,
  plan TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  fee REAL NOT NULL DEFAULT 0,
  payment_status TEXT NOT NULL DEFAULT 'Paid',
  renewed_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(member_id) REFERENCES members(id)
);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL,
  renewal_id INTEGER,
  amount REAL NOT NULL CHECK(amount > 0),
  method TEXT NOT NULL DEFAULT 'Cash',
  reference TEXT DEFAULT '',
  paid_on TEXT NOT NULL,
  notes TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(member_id) REFERENCES members(id) ON DELETE CASCADE,
  FOREIGN KEY(renewal_id) REFERENCES renewals(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_payments_paid_on ON payments(paid_on);
CREATE INDEX IF NOT EXISTS idx_payments_member ON payments(member_id);
CREATE TABLE IF NOT EXISTS notification_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL,
  recipient TEXT NOT NULL,
  reminder_date TEXT NOT NULL,
  days_left INTEGER NOT NULL,
  status TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(member_id, recipient, reminder_date)
);
CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS auth_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(admin_id) REFERENCES admins(id) ON DELETE CASCADE
);
`);
db.exec("PRAGMA foreign_keys = ON;");
const memberColumns = db.prepare("PRAGMA table_info(members)").all().map(c => c.name);
if (!memberColumns.includes("whatsapp_consent")) db.exec("ALTER TABLE members ADD COLUMN whatsapp_consent INTEGER NOT NULL DEFAULT 0");
db.exec(`UPDATE members SET plan = CASE plan
 WHEN 'Monthly' THEN '1 month' WHEN 'Quarterly' THEN '3 months'
 WHEN 'Half-yearly' THEN '6 months' ELSE plan END
 WHERE plan IN ('Monthly','Quarterly','Half-yearly');
UPDATE renewals SET plan = CASE plan
 WHEN 'Monthly' THEN '1 month' WHEN 'Quarterly' THEN '3 months'
 WHEN 'Half-yearly' THEN '6 months' ELSE plan END
 WHERE plan IN ('Monthly','Quarterly','Half-yearly');`);
db.exec(`INSERT INTO payments (member_id, renewal_id, amount, method, paid_on, notes)
  SELECT r.member_id, r.id, r.fee, 'Legacy record', date(r.renewed_at), 'Imported from existing paid membership record'
  FROM renewals r
  WHERE r.payment_status='Paid' AND r.fee > 0
    AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.renewal_id=r.id);`);

function runTransaction(work) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch (_) {}
    throw error;
  }
}

function currentRenewal(memberId) {
  return db.prepare("SELECT * FROM renewals WHERE member_id=? ORDER BY id DESC LIMIT 1").get(memberId) || null;
}
function paymentTotals(renewalId) {
  return db.prepare("SELECT COALESCE(SUM(amount),0) AS paid FROM payments WHERE renewal_id=?").get(renewalId)?.paid || 0;
}
function syncMemberPaymentStatus(memberId, renewalId) {
  const renewal = db.prepare("SELECT * FROM renewals WHERE id=? AND member_id=?").get(renewalId, memberId);
  if (!renewal) return;
  const paid = paymentTotals(renewalId);
  const fee = Number(renewal.fee || 0);
  const status = fee <= 0 || paid >= fee ? "Paid" : paid > 0 ? "Partially paid" : "Pending";
  db.prepare("UPDATE renewals SET payment_status=? WHERE id=?").run(status, renewalId);
  db.prepare("UPDATE members SET payment_status=? WHERE id=?").run(status, memberId);
}
function memberPaymentSnapshot(member) {
  const renewal = currentRenewal(member.id);
  const paid = renewal ? paymentTotals(renewal.id) : 0;
  const fee = Number(renewal?.fee ?? member.fee ?? 0);
  return { ...member, currentRenewalId: renewal?.id ?? null, paidAmount: paid, dueAmount: Math.max(0, fee-paid),
    payment_status: fee <= 0 || paid >= fee ? "Paid" : paid > 0 ? "Partially paid" : "Pending" };
}


app.use(express.json({ limit: "100kb" }));
app.use("/assets", express.static(path.join(__dirname, "public", "assets"), { fallthrough: false }));

const todayISO = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const daysBetween = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
const gymName = process.env.GYM_NAME || "The Bodyline Gym";
const SESSION_COOKIE = "bodyline.sid";
const SESSION_HOURS = 8;
const loginAttempts = new Map();

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString("hex");
}
function tokenHash(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}
function safeEqual(a, b) {
  const aa = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}
function cookieValue(req, name) {
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const index = part.indexOf("=");
    if (index > -1 && part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return "";
}
function setSessionCookie(res, token, maxAgeSeconds) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secure}`);
}
function clearSessionCookie(res) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`);
}
function currentAdmin(req) {
  const token = cookieValue(req, SESSION_COOKIE);
  if (!token) return null;
  return db.prepare(`SELECT a.id, a.email, s.id AS session_id FROM auth_sessions s
    JOIN admins a ON a.id=s.admin_id WHERE s.token_hash=? AND s.expires_at > datetime('now')`).get(tokenHash(token)) || null;
}
function requireAuth(req, res, next) {
  const admin = currentAdmin(req);
  if (!admin) {
    clearSessionCookie(res);
    return res.status(401).json({ error: "Please sign in to continue." });
  }
  req.admin = admin;
  next();
}
function seedAdminFromEnvironment() {
  const email = String(process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  const password = String(process.env.ADMIN_PASSWORD || "");
  const existing = db.prepare("SELECT id FROM admins LIMIT 1").get();
  if (!existing && email && password.length >= 12) {
    const salt = crypto.randomBytes(16).toString("hex");
    db.prepare("INSERT INTO admins (email,password_hash,password_salt) VALUES (?,?,?)")
      .run(email, hashPassword(password, salt), salt);
    console.log(`Initial owner account created for ${email}`);
  } else if (!existing) {
    console.warn("Owner login is not configured. Add ADMIN_EMAIL and ADMIN_PASSWORD (at least 12 characters) to .env, then restart.");
  }
}
seedAdminFromEnvironment();

app.get("/", (req, res) => {
  if (currentAdmin(req)) return res.redirect("/app");
  res.sendFile(path.join(__dirname, "public", "landing.html"));
});
app.get("/login", (req, res) => {
  if (currentAdmin(req)) return res.redirect("/app");
  res.sendFile(path.join(__dirname, "public", "login.html"));
});
app.get("/app", (req, res) => {
  if (!currentAdmin(req)) return res.redirect("/login");
  res.sendFile(path.join(__dirname, "public", "dashboard.html"));
});
app.get("/api/auth/me", requireAuth, (req, res) => res.json({ authenticated: true, email: req.admin.email }));
app.post("/api/auth/login", (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || "unknown";
  const now = Date.now();
  const attempt = loginAttempts.get(ip) || { count: 0, resetAt: now + 15 * 60 * 1000 };
  if (now > attempt.resetAt) { attempt.count = 0; attempt.resetAt = now + 15 * 60 * 1000; }
  if (attempt.count >= 8) return res.status(429).json({ error: "Too many sign-in attempts. Please wait 15 minutes and try again." });
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  if (password.length > 128 || email.length > 254) return res.status(400).json({ error: "Invalid email or password length." });
  const admin = db.prepare("SELECT * FROM admins WHERE email=?").get(email);
  const candidate = admin ? hashPassword(password, admin.password_salt) : hashPassword(password || "invalid-password", "bodyline-fixed-salt");
  if (!admin || !safeEqual(candidate, admin.password_hash)) {
    attempt.count += 1;
    loginAttempts.set(ip, attempt);
    return res.status(401).json({ error: "Email or password is incorrect." });
  }
  loginAttempts.delete(ip);
  db.prepare("DELETE FROM auth_sessions WHERE expires_at <= datetime('now')").run();
  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_HOURS * 60 * 60 * 1000).toISOString().replace("T", " ").slice(0, 19);
  db.prepare("INSERT INTO auth_sessions (admin_id,token_hash,expires_at) VALUES (?,?,?)").run(admin.id, tokenHash(token), expiresAt);
  setSessionCookie(res, token, SESSION_HOURS * 60 * 60);
  res.json({ ok: true, redirect: "/app" });
});
app.post("/api/auth/logout", requireAuth, (req, res) => {
  db.prepare("DELETE FROM auth_sessions WHERE id=?").run(req.admin.session_id);
  clearSessionCookie(res);
  res.json({ ok: true });
});
app.use("/api", (req, res, next) => {
  if (req.path === "/auth/login" || req.path === "/auth/me") return next();
  return requireAuth(req, res, next);
});

function expectedMembershipEndDate(startDate, plan) {
  const months = { "1 month": 1, "3 months": 3, "6 months": 6, "Annual": 12 }[plan];
  if (!months || !/^\d{4}-\d{2}-\d{2}$/.test(String(startDate || ""))) return "";
  const [year, month, day] = startDate.split("-").map(Number);
  const monthIndex = month - 1 + months;
  const targetYear = year + Math.floor(monthIndex / 12);
  const targetMonth = monthIndex % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return `${targetYear}-${String(targetMonth + 1).padStart(2, "0")}-${String(Math.min(day, lastDay)).padStart(2, "0")}`;
}

const PLAN_PRICES = { "1 month": 1000, "3 months": 2200, "6 months": 5000, "Annual": 10000 };

function validateMember(body) {
  const required = ["name", "phone", "plan", "start_date", "end_date"];
  for (const key of required) if (!String(body[key] || "").trim()) return `${key.replace("_", " ")} is required`;
  if (!/^\+?91[0-9]{10}$/.test(String(body.phone).replace(/[\s()-]/g, ""))) return "Enter a valid 10-digit Indian mobile number";
  if (!["1 month","3 months","6 months","Annual"].includes(body.plan)) return "Choose a valid membership plan";
  if (body.end_date < body.start_date) return "Membership end date cannot be before start date";
  if (body.end_date !== expectedMembershipEndDate(body.start_date, body.plan)) return "Membership end date must match the selected plan and start date.";
  if (Number(body.fee || 0) < 0) return "Fee cannot be negative";
  return null;
}

app.get("/api/dashboard", (req, res) => {
  const today = todayISO();
  const members = db.prepare("SELECT * FROM members").all();
  const active = members.filter(m => m.start_date <= today && m.end_date >= today);
  const expired = members.filter(m => m.end_date < today);
  const upcoming = members.filter(m => daysBetween(today, m.end_date) >= 0 && daysBetween(today, m.end_date) <= 7);
  const month = today.slice(0, 7);
  const revenue = db.prepare("SELECT COALESCE(SUM(amount),0) AS total FROM payments WHERE substr(paid_on,1,7)=?").get(month).total;
  const due = members.reduce((sum, m) => sum + memberPaymentSnapshot(m).dueAmount, 0);
  res.json({ total: members.length, active: active.length, expired: expired.length, upcoming: upcoming.length, monthlyRevenue: revenue, outstanding: due, today });
});

app.get("/api/members", (req, res) => {
  const q = String(req.query.q || "").trim();
  const rows = q
    ? db.prepare("SELECT * FROM members WHERE name LIKE ? OR phone LIKE ? ORDER BY end_date ASC").all(`%${q}%`, `%${q}%`)
    : db.prepare("SELECT * FROM members ORDER BY end_date ASC").all();
  const today = todayISO();
  res.json(rows.map(m => ({ ...memberPaymentSnapshot(m), daysLeft: daysBetween(today, m.end_date), status: m.end_date < today ? "Expired" : (m.start_date > today ? "Upcoming" : "Active") })));
});

app.get("/api/members/:id", (req, res) => {
  const member = db.prepare("SELECT * FROM members WHERE id=?").get(req.params.id);
  if (!member) return res.status(404).json({ error: "Member not found" });
  const history = db.prepare("SELECT * FROM renewals WHERE member_id=? ORDER BY renewed_at DESC").all(req.params.id);
  res.json({ ...memberPaymentSnapshot(member), history });
});

app.post("/api/members", (req, res) => {
  const error = validateMember(req.body);
  if (error) return res.status(400).json({ error });
  const b = req.body;
  if (Number(b.fee) !== PLAN_PRICES[b.plan]) return res.status(400).json({ error: "Membership fee does not match the selected plan price." });
  const initialPaid = Number(b.initial_paid || 0);
  if (!Number.isFinite(initialPaid) || initialPaid < 0 || initialPaid > Number(b.fee || 0))
    return res.status(400).json({ error: "Initial payment must be between ₹0 and the membership fee." });
  const member = runTransaction(() => {
    const result = db.prepare(`INSERT INTO members (name,phone,email,plan,start_date,end_date,fee,payment_status,notes,whatsapp_consent)
      VALUES (@name,@phone,@email,@plan,@start_date,@end_date,@fee,'Pending',@notes,@whatsapp_consent)`).run({
        name: b.name.trim(), phone: b.phone.replace(/[\s()-]/g, ""), email: b.email || "", plan: b.plan,
        start_date: b.start_date, end_date: b.end_date, fee: Number(b.fee || 0), notes: b.notes || "",
        whatsapp_consent: b.whatsapp_consent ? 1 : 0
      });
    const memberId = Number(result.lastInsertRowid);
    const renewalResult = db.prepare("INSERT INTO renewals (member_id,plan,start_date,end_date,fee,payment_status) VALUES (?,?,?,?,?,'Pending')")
      .run(memberId, b.plan, b.start_date, b.end_date, Number(b.fee || 0));
    const renewalId = Number(renewalResult.lastInsertRowid);
    if (initialPaid > 0) db.prepare("INSERT INTO payments (member_id,renewal_id,amount,method,reference,paid_on,notes) VALUES (?,?,?,?,?,?,?)")
      .run(memberId, renewalId, initialPaid, b.payment_method || "Cash", b.payment_reference || "", b.payment_date || todayISO(), "Initial membership payment");
    syncMemberPaymentStatus(memberId, renewalId);
    return db.prepare("SELECT * FROM members WHERE id=?").get(memberId);
  });
  res.status(201).json(memberPaymentSnapshot(member));
});

app.put("/api/members/:id", (req, res) => {
  const error = validateMember(req.body);
  if (error) return res.status(400).json({ error });
  const b = req.body;
  const memberId = Number(req.params.id);
  const existing = db.prepare("SELECT * FROM members WHERE id=?").get(memberId);
  if (!existing) return res.status(404).json({ error: "Member not found" });
  const updatedFee = b.plan === existing.plan ? Number(existing.fee) : PLAN_PRICES[b.plan];
  runTransaction(() => {
    db.prepare(`UPDATE members SET name=@name,phone=@phone,email=@email,plan=@plan,start_date=@start_date,
      end_date=@end_date,fee=@fee,notes=@notes,whatsapp_consent=@whatsapp_consent WHERE id=@id`).run({
        id: memberId, name: b.name.trim(), phone: b.phone.replace(/[\s()-]/g, ""), email: b.email || "",
        plan: b.plan, start_date: b.start_date, end_date: b.end_date, fee: updatedFee,
        notes: b.notes || "", whatsapp_consent: b.whatsapp_consent ? 1 : 0
      });
    const renewal = currentRenewal(memberId);
    if (renewal) {
      db.prepare("UPDATE renewals SET plan=?,start_date=?,end_date=?,fee=? WHERE id=?")
        .run(b.plan,b.start_date,b.end_date,updatedFee,renewal.id);
      syncMemberPaymentStatus(memberId,renewal.id);
    }
  });
  res.json(memberPaymentSnapshot(db.prepare("SELECT * FROM members WHERE id=?").get(memberId)));
});

app.post("/api/members/:id/renew", (req, res) => {
  const member = db.prepare("SELECT * FROM members WHERE id=?").get(req.params.id);
  if (!member) return res.status(404).json({ error: "Member not found" });
  const { plan = member.plan, start_date, end_date } = req.body;
  if (!PLAN_PRICES[plan]) return res.status(400).json({ error: "Choose a valid membership plan." });
  const fee = PLAN_PRICES[plan];
  if (!start_date || !end_date || end_date < start_date || end_date !== expectedMembershipEndDate(start_date, plan)) return res.status(400).json({ error: "Enter valid renewal dates for the selected membership plan." });
  runTransaction(() => {
    db.prepare("UPDATE members SET plan=?,start_date=?,end_date=?,fee=?,payment_status='Pending' WHERE id=?")
      .run(plan, start_date, end_date, Number(fee), member.id);
    const renewalResult = db.prepare("INSERT INTO renewals (member_id,plan,start_date,end_date,fee,payment_status) VALUES (?,?,?,?,?,'Pending')")
      .run(member.id, plan, start_date, end_date, Number(fee));
    const renewalId = Number(renewalResult.lastInsertRowid);
    const initialPaid = Number(req.body.initial_paid ?? fee);
    if (!Number.isFinite(initialPaid) || initialPaid < 0 || initialPaid > Number(fee))
      throw new Error("Initial renewal payment must be between ₹0 and the membership fee.");
    if (initialPaid > 0) {
      db.prepare("INSERT INTO payments (member_id,renewal_id,amount,method,reference,paid_on,notes) VALUES (?,?,?,?,?,?,?)")
        .run(member.id, renewalId, initialPaid, req.body.payment_method || "Cash", req.body.payment_reference || "", req.body.payment_date || todayISO(), "Membership renewal payment");
    }
    syncMemberPaymentStatus(member.id, renewalId);
  });
  res.json(db.prepare("SELECT * FROM members WHERE id=?").get(member.id));
});

app.delete("/api/members/:id", (req, res) => {
  const result = runTransaction(() => {
    db.prepare("DELETE FROM notification_logs WHERE member_id=?").run(req.params.id);
    db.prepare("DELETE FROM renewals WHERE member_id=?").run(req.params.id);
    return db.prepare("DELETE FROM members WHERE id=?").run(req.params.id);
  });
  if (!result.changes) return res.status(404).json({ error: "Member not found" });
  res.json({ ok: true });
});


app.get("/api/payments", (req, res) => {
  const rows = db.prepare(`SELECT p.*,m.name AS member_name,m.phone AS member_phone
    FROM payments p JOIN members m ON m.id=p.member_id ORDER BY p.paid_on DESC,p.id DESC LIMIT 500`).all();
  res.json(rows);
});
app.post("/api/members/:id/payments", (req, res) => {
  const member = db.prepare("SELECT * FROM members WHERE id=?").get(req.params.id);
  if (!member) return res.status(404).json({ error: "Member not found" });
  const renewal = currentRenewal(member.id);
  if (!renewal) return res.status(400).json({ error: "No current membership record found." });
  const amount = Number(req.body.amount);
  const rawPaidOn = String(req.body.paid_on || todayISO()).trim();
  let paidOn = rawPaidOn;
  const dmy = rawPaidOn.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (dmy) paidOn = `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  const method = String(req.body.method || "Cash");
  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: "Enter a payment amount greater than zero." });
  if (amount > 10000000) return res.status(400).json({ error: "Payment amount is too large." });
  const dueNow = Math.max(0, Number(renewal.fee || 0) - paymentTotals(renewal.id));
  if (amount > dueNow) return res.status(400).json({ error: `Payment cannot exceed the outstanding balance of ₹${dueNow}.` });
  const isoDateMatch = paidOn.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!isoDateMatch) return res.status(400).json({ error: "Enter a valid payment date." });
  const parsedDate = new Date(Date.UTC(Number(isoDateMatch[1]), Number(isoDateMatch[2])-1, Number(isoDateMatch[3])));
  if (parsedDate.getUTCFullYear() !== Number(isoDateMatch[1]) || parsedDate.getUTCMonth() !== Number(isoDateMatch[2])-1 || parsedDate.getUTCDate() !== Number(isoDateMatch[3]))
    return res.status(400).json({ error: "Enter a valid payment date." });
  if (!["Cash","UPI","Card","Bank transfer","Other"].includes(method)) return res.status(400).json({ error: "Choose a valid payment method." });
  runTransaction(() => {
    db.prepare("INSERT INTO payments (member_id,renewal_id,amount,method,reference,paid_on,notes) VALUES (?,?,?,?,?,?,?)")
      .run(member.id, renewal.id, amount, method, String(req.body.reference || ""), paidOn, String(req.body.notes || ""));
    syncMemberPaymentStatus(member.id, renewal.id);
  });
  res.status(201).json(memberPaymentSnapshot(db.prepare("SELECT * FROM members WHERE id=?").get(member.id)));
});

app.get("/api/reports", (req, res) => {
  const month = /^\d{4}-\d{2}$/.test(String(req.query.month || "")) ? String(req.query.month) : todayISO().slice(0,7);
  const monthCollected = db.prepare("SELECT COALESCE(SUM(amount),0) AS total, COUNT(*) AS count FROM payments WHERE substr(paid_on,1,7)=?").get(month);
  const members = db.prepare("SELECT * FROM members").all();
  const paymentSnapshots = members.map(memberPaymentSnapshot);
  const outstanding = paymentSnapshots.reduce((sum,m)=>sum+m.dueAmount,0);
  const paidMembers = paymentSnapshots.filter(m=>m.payment_status==="Paid").length;
  const partialMembers = paymentSnapshots.filter(m=>m.payment_status==="Partially paid").length;
  const pendingMembers = paymentSnapshots.filter(m=>m.payment_status==="Pending").length;
  const newMembers = db.prepare("SELECT COUNT(*) AS count FROM members WHERE substr(created_at,1,7)=?").get(month).count;
  const renewals = db.prepare("SELECT COUNT(*) AS count FROM renewals WHERE substr(renewed_at,1,7)=?").get(month).count;
  const expired = members.filter(m=>m.end_date<todayISO()).length;
  const monthly = db.prepare(`SELECT substr(paid_on,1,7) AS month, COALESCE(SUM(amount),0) AS collected
    FROM payments WHERE paid_on >= date(?, '-5 months', 'start of month')
    GROUP BY substr(paid_on,1,7) ORDER BY month`).all(month+"-01");
  res.json({month, collected:monthCollected.total, paymentCount:monthCollected.count, outstanding,
    paidMembers,partialMembers,pendingMembers,newMembers,renewals,expired,totalMembers:members.length,monthly});
});
app.get("/api/reports/export.csv", (req,res) => {
  const month = /^\d{4}-\d{2}$/.test(String(req.query.month || "")) ? String(req.query.month) : todayISO().slice(0,7);
  const rows = db.prepare(`
    SELECT
      m.id AS member_id,
      m.name,
      m.phone,
      m.email,
      COALESCE(r.plan, m.plan) AS plan,
      COALESCE(r.start_date, m.start_date) AS start_date,
      COALESCE(r.end_date, m.end_date) AS end_date,
      COALESCE(r.fee, m.fee, 0) AS membership_fee,
      COALESCE((SELECT SUM(p2.amount) FROM payments p2 WHERE p2.renewal_id = r.id), 0) AS total_paid,
      MAX(0, COALESCE(r.fee, m.fee, 0) - COALESCE((SELECT SUM(p3.amount) FROM payments p3 WHERE p3.renewal_id = r.id), 0)) AS outstanding,
      CASE
        WHEN COALESCE(r.fee, m.fee, 0) <= 0 OR COALESCE((SELECT SUM(p4.amount) FROM payments p4 WHERE p4.renewal_id = r.id), 0) >= COALESCE(r.fee, m.fee, 0) THEN 'Paid'
        WHEN COALESCE((SELECT SUM(p5.amount) FROM payments p5 WHERE p5.renewal_id = r.id), 0) > 0 THEN 'Partially paid'
        ELSE 'Pending'
      END AS payment_status,
      COALESCE((SELECT SUM(p6.amount) FROM payments p6 WHERE p6.member_id = m.id AND substr(p6.paid_on,1,7)=?), 0) AS collected_this_month,
      (SELECT MAX(p7.paid_on) FROM payments p7 WHERE p7.member_id = m.id) AS last_payment_date
    FROM members m
    LEFT JOIN renewals r ON r.id = (
      SELECT r2.id FROM renewals r2 WHERE r2.member_id = m.id ORDER BY r2.id DESC LIMIT 1
    )
    ORDER BY m.name COLLATE NOCASE, m.id
  `).all(month);
  const headers = [
    "Member ID","Member Name","Phone","Email","Membership Plan",
    "Membership Start Date","Membership End Date","Membership Fee (INR)",
    "Total Paid for Current Membership (INR)","Outstanding Balance (INR)",
    "Payment Status",`Collected in ${month} (INR)`,"Last Payment Date"
  ];
  const safeCell = value => {
    const text = String(value ?? "");
    return /^[=+\-@]/.test(text) ? "'" + text : text;
  };
  const quote = value => '"' + safeCell(value).replace(/"/g, '""') + '"';
  const csvRows = [
    headers.map(quote).join(","),
    ...rows.map(row => [
      row.member_id,row.name,row.phone,row.email,row.plan,row.start_date,row.end_date,
      row.membership_fee,row.total_paid,row.outstanding,row.payment_status,
      row.collected_this_month,row.last_payment_date
    ].map(quote).join(","))
  ];
  const csv = csvRows.join("\r\n");
  res.setHeader("Content-Type","text/csv; charset=utf-8");
  res.setHeader("Content-Disposition",`attachment; filename="bodyline-member-report-${month}.csv"`);
  res.send("\uFEFF" + csv);
});

async function sendWhatsApp(to, member, daysLeft, recipientType) {
  const enabled = process.env.WHATSAPP_ENABLED === "true";
  const recipient = String(to || "").replace(/\D/g, "");
  if (!recipient) return { status: "skipped", message: "No WhatsApp number configured" };
  const memberMessage = daysLeft === 0
    ? `Hi ${member.name}, your membership at ${gymName} expires today. Please contact us to renew and continue your fitness journey.`
    : `Hi ${member.name}, your ${member.plan} membership at ${gymName} expires in ${daysLeft} day(s). Please renew to continue your fitness journey.`;
  const message = recipientType === "owner"
    ? `Renewal alert: ${member.name} (${member.phone}) has a ${member.plan} membership expiring ${daysLeft === 0 ? "today" : `in ${daysLeft} day(s)`}. Please follow up.`
    : memberMessage;
  if (!enabled) return { status: "preview", message: `[Preview to ${recipientType} ${recipient}] ${message}` };

  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const template = process.env.WHATSAPP_TEMPLATE_NAME;
  const language = process.env.WHATSAPP_TEMPLATE_LANGUAGE || "en";
  if (!token || !phoneId || !template) return { status: "error", message: "WhatsApp API configuration is incomplete" };

  // Configure an approved Meta template with body parameters:
  // {{1}} member name, {{2}} gym name, {{3}} days remaining, {{4}} plan.
  const response = await fetch(`https://graph.facebook.com/v21.0/${phoneId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp", to: recipient, type: "template",
      template: { name: template, language: { code: language }, components: [{
        type: "body", parameters: [
          { type: "text", text: member.name },
          { type: "text", text: gymName },
          { type: "text", text: String(daysLeft) },
          { type: "text", text: member.plan }
        ]
      }] }
    })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || "WhatsApp API request failed");
  return { status: "sent", message, data };
}

async function runReminderJob() {
  const today = todayISO();
  const members = db.prepare("SELECT * FROM members WHERE end_date BETWEEN ? AND ?").all(today, new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10));
  for (const member of members) {
    const daysLeft = daysBetween(today, member.end_date);
    const recipients = [
      ...(member.whatsapp_consent ? [{ type: "member", phone: member.phone }] : []),
      { type: "owner", phone: process.env.OWNER_WHATSAPP }
    ];
    for (const r of recipients) {
      if (!r.phone) continue;
      const already = db.prepare("SELECT id FROM notification_logs WHERE member_id=? AND recipient=? AND reminder_date=?").get(member.id, r.type, today);
      if (already) continue;
      try {
        const result = await sendWhatsApp(r.phone, member, daysLeft, r.type);
        db.prepare("INSERT OR IGNORE INTO notification_logs (member_id,recipient,reminder_date,days_left,status,message) VALUES (?,?,?,?,?,?)")
          .run(member.id, r.type, today, daysLeft, result.status, result.message);
      } catch (err) {
        db.prepare("INSERT OR IGNORE INTO notification_logs (member_id,recipient,reminder_date,days_left,status,message) VALUES (?,?,?,?,?,?)")
          .run(member.id, r.type, today, daysLeft, "error", err.message);
        console.error("WhatsApp reminder failed:", err.message);
      }
    }
  }
}
app.get("/api/notifications", (req, res) => {
  res.json(db.prepare(`SELECT n.*,m.name AS member_name FROM notification_logs n
    LEFT JOIN members m ON m.id=n.member_id ORDER BY n.created_at DESC LIMIT 100`).all());
});
app.post("/api/notifications/run", async (req, res) => {
  await runReminderJob();
  res.json({ ok: true, message: "Reminder check completed. See notification history for results." });
});

const hour = Number(process.env.REMINDER_HOUR || 9);
cron.schedule(`0 ${hour} * * *`, () => runReminderJob().catch(console.error), { timezone: process.env.TIMEZONE || "Asia/Kolkata" });

app.get("*", (req, res) => res.status(404).send("Page not found"));
app.listen(PORT, () => console.log(`${gymName} OS running at http://localhost:${PORT}`));
