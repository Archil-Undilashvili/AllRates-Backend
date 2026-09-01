const express = require('express');
const router = express.Router();
const RateAlert = require('../models/RateAlert');
const { verifyToken } = require('../middleware/auth');
const { processRateAlerts, resolveAlertCurrentRate } = require('../services/alertProcessor');

const ALLOWED_PAIRS = ['USDGEL', 'EURGEL', 'GBPGEL', 'RUBGEL', 'TRYGEL'];
const ALLOWED_SIDES = ['buy', 'sell'];
const ALLOWED_OPERATORS = ['lt', 'gt', 'pct'];
const MAX_ALERTS_PER_USER = 10;
const RATE_ONLY_ALERT_TYPES = ['official', 'forex', 'crypto', 'fuel', 'asset'];

function scheduleAlertProcessing(reason) {
  setTimeout(() => {
    processRateAlerts().catch(error => {
      console.error(`Alert-ების background შემოწმების შეცდომა (${reason}):`, error.message);
    });
  }, 0);
}

function normalizeAlertPayload(body = {}) {
  const requestedType = String(body.alertType || '').trim().toLowerCase();
  const companyKey = String(body.companyKey || '').trim().toLowerCase();
  const companyName = String(body.companyName || '').trim();
  const watchItemId = String(body.watchItemId || '').trim();
  const displayName = String(body.displayName || '').trim();
  const rawPair = String(body.pair || '').trim();
  const normalizedPair = rawPair.toUpperCase();
  const looksLikeMarketAlert = String(body.side || '').trim() === 'rate'
    || (!companyKey && !companyName && normalizedPair && !ALLOWED_PAIRS.includes(normalizedPair))
    || ['FOREX', 'CRYPTO', 'ASSET', 'OFFICIAL', 'FUEL'].includes(companyName.toUpperCase());
  const alertType = requestedType || (looksLikeMarketAlert ? 'forex' : 'company');
  const pair = ['asset', 'fuel'].includes(alertType) ? rawPair : normalizedPair;
  const side = String(body.side || (RATE_ONLY_ALERT_TYPES.includes(alertType) ? 'rate' : '')).trim();
  const operator = String(body.operator || '').trim();
  const targetRate = Number(body.targetRate);

  if (!['official', 'market', 'company', 'forex', 'crypto', 'fuel', 'asset'].includes(alertType)) throw new Error('აირჩიეთ სწორი alert ტიპი');
  if (alertType === 'company') {
    if (!companyKey || !companyName) throw new Error('აირჩიეთ კომპანია');
    if (!ALLOWED_PAIRS.includes(pair)) throw new Error('აირჩიეთ სწორი სავალუტო წყვილი');
    if (!ALLOWED_SIDES.includes(side)) throw new Error('აირჩიეთ ყიდვა ან გაყიდვა');
  } else if (alertType === 'market') {
    if (!ALLOWED_PAIRS.includes(pair)) throw new Error('აირჩიეთ სწორი საბაზრო წყვილი');
    if (!ALLOWED_SIDES.includes(side)) throw new Error('აირჩიეთ ყიდვა ან გაყიდვა');
  } else if (alertType === 'official') {
    if (!/^[A-Z]{3}GEL$/.test(pair)) throw new Error('აირჩიეთ სწორი ოფიციალური კურსი');
  } else if (alertType === 'forex') {
    if (!/^[A-Z]{6,12}$/.test(pair)) throw new Error('აირჩიეთ სწორი FOREX წყვილი');
  } else if (alertType === 'crypto') {
    if (!/^[A-Z0-9]{2,20}USDT$/.test(pair)) throw new Error('აირჩიეთ სწორი კრიპტო წყვილი');
  } else if (alertType === 'fuel') {
    if (!/^[a-z0-9_-]{2,40}$/i.test(pair)) throw new Error('აირჩიეთ სწორი საწვავის კატეგორია');
  } else {
    if (!pair || pair.length > 80) throw new Error('აირჩიეთ სწორი აქტივი');
  }
  if (!ALLOWED_OPERATORS.includes(operator)) throw new Error('აირჩიეთ სწორი Alert-ის ტიპი');
  if (!Number.isFinite(targetRate) || targetRate <= 0) throw new Error('ჩაწერეთ სწორი სამიზნე მაჩვენებელი');

  return {
    alertType,
    watchItemId,
    displayName,
    companyKey: alertType === 'company' ? companyKey : '',
    companyName: alertType === 'company' ? companyName : ({ crypto: 'CRYPTO', asset: 'ASSET', official: 'OFFICIAL', fuel: 'FUEL', market: 'MARKET' }[alertType] || 'FOREX'),
    pair,
    side: RATE_ONLY_ALERT_TYPES.includes(alertType) ? 'rate' : side,
    operator,
    targetRate,
    targetPercent: operator === 'pct' ? targetRate : undefined
  };
}

async function normalizeAndValidateAlertPayload(body = {}) {
  const payload = normalizeAlertPayload(body);
  const currentRate = await resolveAlertCurrentRate(payload);
  if (!Number.isFinite(currentRate) || currentRate <= 0) {
    throw new Error('მიმდინარე ფასი ვერ მოიძებნა');
  }

  if (payload.operator === 'gt' && payload.targetRate <= currentRate) {
    throw new Error(`სამიზნე ფასი უნდა იყოს მიმდინარე ფასზე მეტი: ${currentRate}`);
  }
  if (payload.operator === 'lt' && payload.targetRate >= currentRate) {
    throw new Error(`სამიზნე ფასი უნდა იყოს მიმდინარე ფასზე ნაკლები: ${currentRate}`);
  }

  return {
    ...payload,
    baselineRate: payload.operator === 'pct' ? currentRate : undefined
  };
}

router.get('/', verifyToken, async (req, res) => {
  try {
    const alerts = await RateAlert.find({ userId: req.user.userId }).sort({ createdAt: 1 });
    res.json({ alerts });
  } catch (error) {
    console.error('Alert-ების წამოღების შეცდომა:', error);
    res.status(500).json({ message: 'Alert-ების წამოღება ვერ მოხერხდა' });
  }
});

router.post('/', verifyToken, async (req, res) => {
  try {
    const count = await RateAlert.countDocuments({ userId: req.user.userId, status: 'active' });
    if (count >= MAX_ALERTS_PER_USER) {
      return res.status(400).json({ message: `მაქსიმუმ ${MAX_ALERTS_PER_USER} alert-ის შექმნაა შესაძლებელი` });
    }

    const payload = await normalizeAndValidateAlertPayload(req.body);
    const alert = await RateAlert.create({
      userId: req.user.userId,
      ...payload
    });
    scheduleAlertProcessing('create');
    res.status(201).json({ alert });
  } catch (error) {
    res.status(400).json({ message: error.message || 'Alert-ის შექმნა ვერ მოხერხდა' });
  }
});

router.put('/:id', verifyToken, async (req, res) => {
  try {
    const current = await RateAlert.findOne({ _id: req.params.id, userId: req.user.userId });
    if (!current) return res.status(404).json({ message: 'Alert ვერ მოიძებნა' });
    const payload = await normalizeAndValidateAlertPayload(req.body);
    Object.assign(current, payload, {
      status: 'active',
      triggeredAt: undefined,
      triggeredRate: undefined,
      sentTo: undefined
    });
    await current.save();
    scheduleAlertProcessing('update');
    res.json({ alert: current });
  } catch (error) {
    res.status(400).json({ message: error.message || 'Alert-ის შენახვა ვერ მოხერხდა' });
  }
});

router.delete('/:id', verifyToken, async (req, res) => {
  try {
    const deleted = await RateAlert.findOneAndDelete({ _id: req.params.id, userId: req.user.userId });
    if (!deleted) return res.status(404).json({ message: 'Alert ვერ მოიძებნა' });
    res.json({ message: 'Alert წაშლილია' });
  } catch (error) {
    res.status(500).json({ message: 'Alert-ის წაშლა ვერ მოხერხდა' });
  }
});

module.exports = router;
