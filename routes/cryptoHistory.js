const express = require('express');

const router = express.Router();
const BINANCE_API = 'https://data-api.binance.vision/api/v3/klines';
const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 120;
const cache = new Map();
const pending = new Map();
const failures = new Map();
let retryAfter = 0;

const ASSETS = {
  BTC: { symbol: 'BTCUSDT' },
  ETH: { symbol: 'ETHUSDT' },
  USDT: { symbol: 'USDCUSDT', invert: true },
  BNB: { symbol: 'BNBUSDT' },
  SOL: { symbol: 'SOLUSDT' },
  USDC: { symbol: 'USDCUSDT' },
  XRP: { symbol: 'XRPUSDT' },
  DOGE: { symbol: 'DOGEUSDT' },
  TON: { symbol: 'TONUSD', provider: 'kraken' },
  ADA: { symbol: 'ADAUSDT' }
};

function boundedDays(value) {
  const parsed = Number(value);
  return [7, 30, 90, 365, 1095, 1825].includes(parsed) ? parsed : 30;
}

function requestShape(days) {
  if (days <= 7) return { interval: '1h', limit: days * 24 + 1 };
  if (days <= 30) return { interval: '4h', limit: days * 6 + 1 };
  if (days <= 90) return { interval: '1d', limit: days + 1 };
  if (days <= 365) return { interval: '1d', limit: days + 1 };
  if (days <= 1095) return { interval: '3d', limit: Math.ceil(days / 3) + 1 };
  return { interval: '1w', limit: Math.ceil(days / 7) + 1 };
}

function pruneCache(now = Date.now()) {
  for (const [key, entry] of cache) if (entry.expiresAt <= now) cache.delete(key);
  while (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
}

async function fetchHistory(asset, days) {
  const config = ASSETS[asset] || {symbol: `${asset}USDT`};
  const { interval, limit } = requestShape(days);
  const endTime = Date.now();
  const startTime = endTime - days * 24 * 60 * 60 * 1000;
  if (config.provider === 'kraken') {
    // Daily candles keep observation times compatible with other crypto series.
    // Kraken returns at most 720 observations; disclose shorter coverage.
    const minutes = days <= 7 ? 60 : days <= 30 ? 240 : 1440;
    const url = new URL('https://api.kraken.com/0/public/OHLC');
    url.search = new URLSearchParams({pair: config.symbol, interval: String(minutes), since: String(Math.floor(startTime / 1000))});
    const response = await fetch(url, {signal: AbortSignal.timeout(12000)});
    const body = await response.json();
    if (!response.ok || body.error?.length) throw new Error('Kraken history unavailable');
    const rows = Object.values(body.result || {}).find(Array.isArray) || [];
    const points = rows.map(row => ({time: (Number(row[0]) + minutes * 60) * 1000, rate: Number(row[4])}))
      .filter(p => Number.isFinite(p.time) && Number.isFinite(p.rate) && p.rate > 0 && p.time <= endTime && p.time >= startTime)
      .map(p => ({timestamp: new Date(p.time).toISOString(), rate:p.rate}));
    if (points.length < 2) throw new Error('Not enough Kraken history');
    return {asset, symbol:config.symbol, quote:'USD', days, interval: minutes === 60 ? '1h' : minutes === 240 ? '4h' : '1d', source:'Kraken Spot', count:points.length, points, updatedAt:new Date().toISOString(), limitedHistory: Date.parse(points[0].timestamp) > startTime + minutes * 120000};
  }
  const url = new URL(BINANCE_API);
  url.searchParams.set('symbol', config.symbol);
  url.searchParams.set('interval', interval);
  url.searchParams.set('startTime', String(startTime));
  url.searchParams.set('endTime', String(endTime));
  url.searchParams.set('limit', String(Math.min(limit, 1000)));

  const response = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
  if (response.status === 429 || response.status === 418) {
    retryAfter = Date.now() + Math.max(60000, Number(response.headers.get('retry-after') || 60) * 1000);
  }
  const body = await response.json();
  if (!response.ok || !Array.isArray(body)) throw new Error(body?.msg || `Binance HTTP ${response.status}`);

  const points = body.filter(row => Number.isFinite(Number(row[6])) && Number(row[6]) < endTime).map(row => {
    const close = Number(row[4]);
    return { timestamp: new Date(Number(row[6]) + 1).toISOString(), rate: config.invert ? 1 / close : close };
  }).filter(point => Number.isFinite(point.rate) && point.rate > 0);
  if (points.length < 2) throw new Error('Not enough Binance history');

  const intervalMs = {'1h':3600000,'4h':14400000,'1d':86400000,'3d':259200000,'1w':604800000}[interval];
  return { asset, symbol: config.symbol, quote: config.invert ? 'USDC' : 'USDT', days, interval, count: points.length, source: 'Binance Spot', points, updatedAt:new Date().toISOString(), limitedHistory:Date.parse(points[0].timestamp) > startTime + intervalMs * 2 };
}

router.get('/:asset', async (req, res) => {
  const asset = String(req.params.asset || '').toUpperCase();
  if (!/^[A-Z0-9]{2,20}$/.test(asset)) return res.status(404).json({ error: 'Unsupported crypto asset' });
  if (req.query.days !== undefined && ![7,30,90,365,1095,1825].includes(Number(req.query.days))) return res.status(400).json({error:'Unsupported period'});
  const days = boundedDays(req.query.days);
  const key = `${asset}:${days}`;
  const now = Date.now();
  const hit = cache.get(key);
  res.set('Cache-Control', 'public, max-age=300, stale-while-revalidate=600');
  if (hit?.expiresAt > now) return res.json({ ...hit.payload, cached: true });
  if ((ASSETS[asset]?.provider !== 'kraken' && retryAfter > now) || (failures.get(key) || 0) > now) {
    res.set('Cache-Control', 'no-store');
    return res.status(503).json({error:'ისტორია დროებით მიუწვდომელია. სცადეთ მოგვიანებით.'});
  }

  try {
    let task = pending.get(key);
    if (!task) {
      task = fetchHistory(asset, days).then(payload => {
        pruneCache();
        cache.set(key, {expiresAt:Date.now() + CACHE_TTL_MS,payload});
        failures.delete(key);
        return payload;
      }).catch(error => {
        for (const [failedKey, expiry] of failures) if (expiry <= Date.now()) failures.delete(failedKey);
        if (failures.size >= MAX_CACHE_ENTRIES) failures.delete(failures.keys().next().value);
        failures.set(key, Date.now() + 60000);
        throw error;
      }).finally(() => pending.delete(key));
      pending.set(key, task);
    }
    const payload = await task;
    res.json({ ...payload, cached: false });
  } catch (error) {
    console.error(`Crypto history error (${key}):`, error.message);
    res.set('Cache-Control', 'no-store');
    res.status(502).json({ error: 'კრიპტოვალუტის ისტორია დროებით მიუწვდომელია' });
  }
});

module.exports = router;
module.exports._test = { boundedDays, requestShape, ASSETS };
