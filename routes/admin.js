// ადმინ პანელი (/api/admin) — მხოლოდ მფლობელისთვის.
// წვდომას სჭირდება: ავტორიზებული, აქტიური ანგარიში, რომლის ელფოსტაც ADMIN_EMAILS-შია,
// და ამავე ელფოსტაზე გაგზავნილი 6-ნიშნა კოდი (მოქმედებს 12 საათი, მხოლოდ იმ სესიაში, სადაც მოითხოვე).
// დანარჩენი ყველა იღებს 404-ს, ასე რომ პანელის არსებობა არ ჩანს. ყოველი ნახვა იწერება AdminAudit-ში.
const express = require('express');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const RateAlert = require('../models/RateAlert');
const UserDashboard = require('../models/UserDashboard');
const { AdminCode, AdminUnlock, AdminAudit } = require('../models/Admin');
const { sendEmail } = require('../services/alertMailer');

const router = express.Router();
const JWT_SECRET = process.env.JWT_SECRET || 'secret_key_for_testing_123';
const UNLOCK_HOURS = 12;
const CODE_MINUTES = 10;

function adminEmails() {
  return new Set(String(process.env.ADMIN_EMAILS || 'g.undilashvili1993@gmail.com')
    .split(',').map(e => e.trim().toLowerCase()).filter(Boolean));
}
function isAdminUser(user) {
  return Boolean(user) && user.status !== 'blocked' && adminEmails().has(String(user.email || '').toLowerCase());
}

// მარტივი in-memory ლიმიტი (ერთი სერვისის ინსტანსისთვის საკმარისია).
const hits = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  const list = (hits.get(key) || []).filter(t => now - t < windowMs);
  list.push(now);
  hits.set(key, list);
  return list.length > max;
}

const notFound = res => res.status(404).json({ message: 'Not found' });
const tokenHash = token => crypto.createHash('sha256').update(token).digest('hex');
const codeKey = (userId, th, code) => crypto.createHmac('sha256', JWT_SECRET).update(`admin:${userId}:${th}:${code}`).digest('hex');

async function audit(user, action, target = '') {
  try { await AdminAudit.create({ admin: user.email, action, target: String(target).slice(0, 200) }); } catch (_) { /* audit არ უნდა აჩერებდეს პანელს */ }
}

// ტოკენი + ადმინის ელფოსტა. არაადმინს 404.
async function adminSession(req, res, next) {
  try {
    const raw = String(req.header('Authorization') || '').replace(/^Bearer\s+/i, '');
    if (!raw) return notFound(res);
    let payload;
    try { payload = jwt.verify(raw, JWT_SECRET); } catch (_) { return notFound(res); }
    const user = await User.findById(payload.userId);
    if (!isAdminUser(user)) return notFound(res);
    req.adminUser = user;
    req.tokenHash = tokenHash(raw);
    req.tokenExp = payload.exp ? new Date(payload.exp * 1000) : new Date(Date.now() + UNLOCK_HOURS * 3600e3);
    next();
  } catch (error) {
    console.error('Admin session error:', error.message);
    notFound(res);
  }
}
async function isUnlocked(req) {
  return Boolean(await AdminUnlock.exists({ _id: req.tokenHash, until: { $gt: new Date() } }));
}
async function requireUnlocked(req, res, next) {
  if (!(await isUnlocked(req))) return res.status(403).json({ message: 'locked' });
  next();
}

router.use(adminSession);

router.get('/me', async (req, res) => {
  res.json({ email: req.adminUser.email, name: req.adminUser.name, unlocked: await isUnlocked(req) });
});

router.post('/code', async (req, res) => {
  const user = req.adminUser;
  if (limited(`code:${user._id}`, 5, 3600e3)) return res.status(429).json({ message: 'ძალიან ბევრი კოდი. სცადე ერთ საათში.' });
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await AdminCode.deleteMany({ userId: user._id });
  await AdminCode.create({ _id: codeKey(user._id, req.tokenHash, code), userId: user._id, expiresAt: new Date(Date.now() + CODE_MINUTES * 60e3) });
  try {
    await sendEmail({
      to: user.email,
      subject: 'AllRates.ge ადმინ კოდი',
      text: `შენი AllRates.ge ადმინ პანელის კოდია: ${code}\n\nმოქმედებს ${CODE_MINUTES} წუთი, ერთხელ და მხოლოდ იმ ბრაუზერში, სადაც მოითხოვე. თუ შენ არ მოგითხოვია, შეცვალე პაროლი.`
    });
  } catch (error) {
    console.error('Admin code email failed:', error.message);
    return res.status(503).json({ message: 'კოდი ვერ გაიგზავნა. სცადე თავიდან.' });
  }
  await audit(user, 'code-sent');
  res.json({ sent: true });
});

router.post('/unlock', async (req, res) => {
  const user = req.adminUser;
  if (limited(`unlock:${user._id}`, 8, 15 * 60e3)) return res.status(429).json({ message: 'ძალიან ბევრი ცდა. მოიცადე 15 წუთი.' });
  const code = String(req.body?.code || '').trim();
  if (!/^\d{6}$/.test(code)) return res.status(400).json({ message: 'შეიყვანე 6-ნიშნა კოდი.' });
  const row = await AdminCode.findOneAndDelete({ _id: codeKey(user._id, req.tokenHash, code), userId: user._id, expiresAt: { $gt: new Date() } });
  if (!row) { await audit(user, 'code-wrong'); return res.status(400).json({ message: 'კოდი არასწორია ან ვადა გაუვიდა.' }); }
  const until = new Date(Math.min(Date.now() + UNLOCK_HOURS * 3600e3, req.tokenExp.getTime()));
  await AdminUnlock.replaceOne({ _id: req.tokenHash }, { _id: req.tokenHash, userId: user._id, until }, { upsert: true });
  await audit(user, 'unlocked');
  res.json({ unlocked: true });
});

router.post('/lock', async (req, res) => {
  await AdminUnlock.deleteOne({ _id: req.tokenHash });
  await audit(req.adminUser, 'locked');
  res.json({ unlocked: false });
});

// ---------- მონაცემები (მხოლოდ გახსნილ სესიაში) ----------
router.use(requireUnlocked);

const DAY = 24 * 3600e3;
const iso = d => (d ? new Date(d).toISOString() : null);

function alertView(a) {
  return {
    id: String(a._id),
    type: a.alertType,
    name: a.displayName || a.companyName || a.pair,
    company: a.companyName || '',
    pair: a.pair,
    side: a.side,
    operator: a.operator,
    target: a.operator === 'pct' ? (a.targetPercent ?? a.targetRate) : a.targetRate,
    baseline: a.baselineRate ?? null,
    status: a.status,
    createdAt: iso(a.createdAt),
    triggeredAt: iso(a.triggeredAt),
    triggeredRate: a.triggeredRate ?? null
  };
}

router.get('/overview', async (req, res) => {
  await audit(req.adminUser, 'overview');
  const now = Date.now();
  const week = new Date(now - 7 * DAY), month = new Date(now - 30 * DAY);
  const [users, verified, blocked, new7, new30, login7, login30, alertsActive, alertsTriggered, triggered7, alertUsers, byType, regs, watchUsers] = await Promise.all([
    User.countDocuments({}),
    User.countDocuments({ isVerified: true }),
    User.countDocuments({ status: 'blocked' }),
    User.countDocuments({ createdAt: { $gte: week } }),
    User.countDocuments({ createdAt: { $gte: month } }),
    User.countDocuments({ lastLoginAt: { $gte: week } }),
    User.countDocuments({ lastLoginAt: { $gte: month } }),
    RateAlert.countDocuments({ status: 'active' }),
    RateAlert.countDocuments({ status: 'triggered' }),
    RateAlert.countDocuments({ triggeredAt: { $gte: week } }),
    RateAlert.distinct('userId').then(x => x.length),
    RateAlert.aggregate([{ $group: { _id: '$alertType', n: { $sum: 1 } } }, { $sort: { n: -1 } }]),
    User.aggregate([
      { $match: { createdAt: { $gte: month } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'Asia/Tbilisi' } }, n: { $sum: 1 } } },
      { $sort: { _id: 1 } }
    ]),
    UserDashboard.countDocuments({ 'watchlist.0': { $exists: true } })
  ]);
  res.json({
    users, verified, blocked, new7, new30, login7, login30,
    alertsActive, alertsTriggered, triggered7, alertUsers, watchUsers,
    alertsByType: byType.map(t => ({ type: t._id || 'company', n: t.n })),
    registrations: regs.map(r => ({ day: r._id, n: r.n }))
  });
});

router.get('/users', async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  await audit(req.adminUser, 'users', q);
  const esc = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const query = q ? { $or: [{ email: { $regex: esc } }, { name: { $regex: esc, $options: 'i' } }] } : {};
  const rows = await User.find(query, 'name email isVerified status createdAt lastLoginAt').sort({ createdAt: -1 }).limit(1000).lean();
  const ids = rows.map(r => r._id);
  const [alerts, dashboards] = await Promise.all([
    RateAlert.aggregate([
      { $match: { userId: { $in: ids } } },
      { $group: { _id: '$userId', total: { $sum: 1 }, active: { $sum: { $cond: [{ $eq: ['$status', 'active'] }, 1, 0] } }, triggered: { $sum: { $cond: [{ $eq: ['$status', 'triggered'] }, 1, 0] } }, last: { $max: '$updatedAt' } } }
    ]),
    UserDashboard.find({ userId: { $in: ids } }, 'userId watchlist updatedAt').lean()
  ]);
  const a = new Map(alerts.map(x => [String(x._id), x]));
  const d = new Map(dashboards.map(x => [String(x.userId), x]));
  res.json({
    users: rows.map(r => {
      const al = a.get(String(r._id)) || {}; const db = d.get(String(r._id)) || {};
      const last = [r.lastLoginAt, al.last, db.updatedAt].filter(Boolean).map(x => new Date(x).getTime());
      return {
        id: String(r._id), name: r.name, email: r.email, verified: Boolean(r.isVerified), status: r.status,
        createdAt: iso(r.createdAt), lastLoginAt: iso(r.lastLoginAt), lastActivity: last.length ? iso(Math.max(...last)) : null,
        alertsActive: al.active || 0, alertsTriggered: al.triggered || 0, alertsTotal: al.total || 0,
        watchlist: Array.isArray(db.watchlist) ? db.watchlist.length : 0
      };
    })
  });
});

router.get('/users/:id', async (req, res) => {
  if (!/^[a-f0-9]{24}$/i.test(req.params.id)) return res.status(404).json({ message: 'ვერ მოიძებნა' });
  const u = await User.findById(req.params.id, '-password').lean();
  if (!u) return res.status(404).json({ message: 'ვერ მოიძებნა' });
  await audit(req.adminUser, 'user', u.email);
  const [alerts, dash] = await Promise.all([
    RateAlert.find({ userId: u._id }).sort({ createdAt: -1 }).lean(),
    UserDashboard.findOne({ userId: u._id }).lean()
  ]);
  const watchlist = (dash?.watchlist || []).map(w => ({
    title: w?.title || w?.id || '',
    subtitle: w?.subtitle || '',
    category: w?.category || '',
    value: w?.value || w?.sell || ''
  }));
  res.json({
    account: { id: String(u._id), name: u.name, email: u.email, verified: Boolean(u.isVerified), status: u.status, createdAt: iso(u.createdAt), lastLoginAt: iso(u.lastLoginAt), updatedAt: iso(u.updatedAt) },
    alerts: alerts.map(alertView),
    watchlist,
    dashboardUpdatedAt: iso(dash?.updatedAt)
  });
});

router.get('/alerts', async (req, res) => {
  await audit(req.adminUser, 'alerts');
  const alerts = await RateAlert.find({}).sort({ createdAt: -1 }).limit(500).lean();
  const users = await User.find({ _id: { $in: [...new Set(alerts.map(a => String(a.userId)))] } }, 'name email').lean();
  const map = new Map(users.map(u => [String(u._id), u]));
  res.json({ alerts: alerts.map(a => ({ ...alertView(a), userId: String(a.userId), email: map.get(String(a.userId))?.email || '', userName: map.get(String(a.userId))?.name || '' })) });
});

router.get('/audit', async (req, res) => {
  const entries = await AdminAudit.find({}).sort({ at: -1 }).limit(200).lean();
  res.json({ entries: entries.map(e => ({ at: iso(e.at), admin: e.admin, action: e.action, target: e.target || '' })) });
});

// ახალი რეგისტრაციის შეტყობინება ადმინებს (ფონურად; რეგისტრაციას არ აჩერებს).
function notifyNewUser(user) {
  const to = [...adminEmails()].filter(e => e !== String(user.email || '').toLowerCase());
  if (!to.length) return;
  (async () => {
    const total = await User.countDocuments({}).catch(() => null);
    const at = new Date(user.createdAt || Date.now()).toLocaleString('en-GB', { timeZone: 'Asia/Tbilisi', hour12: false });
    const text = `AllRates.ge-ზე ახალი მომხმარებელი დარეგისტრირდა.\n\nსახელი: ${user.name}\nელფოსტა: ${user.email}\nდრო: ${at} (თბილისი)${total ? `\nსულ მომხმარებელი: ${total}` : ''}\n\nადმინ პანელი: https://allrates.ge/admin`;
    for (const addr of to) {
      try { await sendEmail({ to: addr, subject: `AllRates.ge: ახალი მომხმარებელი — ${user.email}`, text }); }
      catch (error) { console.error('New-user admin email failed:', error.message); }
    }
  })();
}

module.exports = router;
module.exports.isAdminUser = isAdminUser;
module.exports.notifyNewUser = notifyNewUser;
