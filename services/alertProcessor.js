const Rate = require('../models/Rate');
const RateAlert = require('../models/RateAlert');
const User = require('../models/User');
const MarketRateHistory = require('../models/MarketRateHistory');
const GasPrice = require('../models/GasPrice');
const axios = require('axios');
const { sendRateAlertEmail } = require('./alertMailer');
const { getSheetsCache } = require('./sheetsCache');

const FOREX_PAIR_COLUMNS = [
  ['Pair (Popular)', 'Rate (Popular)'],
  ['Pair (vs USD)', 'Rate (vs USD)'],
  ['Pair (vs EUR)', 'Rate (vs EUR)'],
  ['Pair (vs GBP)', 'Rate (vs GBP)'],
  ['Pair (vs CHF)', 'Rate (vs CHF)']
];
let forexCache = { fetchedAt: 0, rates: new Map() };
let cryptoCache = { fetchedAt: 0, rates: new Map() };
let assetCache = { fetchedAt: 0, rates: new Map() };
let officialCache = { fetchedAt: 0, rates: new Map() };
let marketCache = { fetchedAt: 0, rates: new Map() };
let fuelCache = { fetchedAt: 0, rates: new Map() };

const COINGECKO_CRYPTO_IDS = {
  BTC: 'bitcoin',
  ETH: 'ethereum',
  USDT: 'tether',
  BNB: 'binancecoin',
  SOL: 'solana',
  XRP: 'ripple',
  DOGE: 'dogecoin',
  ADA: 'cardano',
  TON: 'toncoin',
  USDC: 'usd-coin'
};

const PAIR_FIELD_MAP = {
  USDGEL: { buy: 'usdBuy', sell: 'usdSell' },
  EURGEL: { buy: 'eurBuy', sell: 'eurSell' },
  GBPGEL: { buy: 'gbpBuy', sell: 'gbpSell' },
  RUBGEL: { buy: 'rubBuy', sell: 'rubSell' },
  TRYGEL: { buy: 'tryBuy', sell: 'trySell' }
};
const GAS_MARKET_CATEGORIES = [
  {
    key: 'super',
    match: (text) => (text.includes('სუპერ') || text.includes('super')) && !text.includes('premium') && !text.includes('პრემიუმ')
  },
  {
    key: 'premium',
    match: (text) => text.includes('პრემიუმ') || text.includes('premium') || text.includes('avangard')
  },
  {
    key: 'regular',
    match: (text) => text.includes('რეგულარ') || text.includes('regular')
  },
  {
    key: 'diesel',
    match: (text) => text.includes('დიზელ') || text.includes('diesel')
  },
  {
    key: 'lpg',
    match: (text) => (text.includes('lpg') || text.includes('თხევად') || text.includes('გაზი') || text.includes('აირი')) && !text.includes('ბუნებრივ')
  }
];
const ALERT_PROCESS_BATCH_SIZE = Math.max(50, Number(process.env.ALERT_PROCESS_BATCH_SIZE || 500));

function normalizeCompanyKey(value) {
  const raw = String(value || '').toLowerCase();
  const compact = raw.split('(')[0].replace(/[^a-z]/g, '');
  const aliases = {
    basisbank: 'bb',
    inteliexpress: 'inex',
    expresslombard: 'expresslombard',
    express: 'expresslombard',
    hashbank: 'hash',
    isbank: 'is',
    terabank: 'tera',
    leadercredit: 'leader',
    smartfin: 'smarti',
    smart: 'smarti',
    georgian: 'georgiancredit',
    tbilmicrocredit: 'tbmc',
    alpha: 'alphaexpress',
    cartubank: 'cartu',
    bankofgeorgia: 'bog'
  };
  return aliases[compact] || compact;
}

function getCurrentRate(rate, alert) {
  const fields = PAIR_FIELD_MAP[alert.pair];
  if (!fields) return NaN;
  const field = alert.side === 'buy' ? fields.buy : fields.sell;
  return Number(rate[field]);
}

function normalizeSheetRows(raw) {
  if (raw?.data && Array.isArray(raw.data)) {
    const headers = raw.data[0] || [];
    return raw.data.slice(1).map(row => {
      const obj = {};
      headers.forEach((header, index) => {
        obj[header] = row[index];
      });
      return obj;
    });
  }
  return Array.isArray(raw) ? raw : [];
}

async function loadSheetRows() {
  const cache = await getSheetsCache();
  if (!cache.data) {
    throw new Error(cache.error || 'Sheets data unavailable');
  }
  return normalizeSheetRows({ data: cache.data });
}

function parseNumber(value) {
  if (typeof value === 'number') return value;
  const normalized = String(value || '').replace(/,/g, '').trim();
  return Number(normalized);
}

function todayIsoDate() {
  return new Date().toISOString().split('T')[0];
}

async function loadOfficialRates() {
  const now = Date.now();
  if (now - officialCache.fetchedAt < 55_000 && officialCache.rates.size) {
    return officialCache.rates;
  }

  const response = await axios.get('https://nbg.gov.ge/gw/api/ct/monetarypolicy/currencies/ka/json', {
    timeout: 15000,
    params: { date: todayIsoDate() }
  });
  const currencies = Array.isArray(response.data?.[0]?.currencies) ? response.data[0].currencies : [];
  const rates = new Map();
  currencies.forEach(item => {
    const code = String(item.code || '').trim().toUpperCase();
    const rate = Number(item.rate);
    if (code && Number.isFinite(rate)) rates.set(`${code}GEL`, rate);
  });

  if (!rates.size) throw new Error('Official alert rates unavailable');
  officialCache = { fetchedAt: now, rates };
  return rates;
}

async function loadMarketRates() {
  const now = Date.now();
  if (now - marketCache.fetchedAt < 55_000 && marketCache.rates.size) {
    return marketCache.rates;
  }

  const rates = new Map();
  const record = await MarketRateHistory.findOne().sort({ timestamp: -1 }).lean();
  ['usdgel', 'eurgel', 'gbpgel', 'rubgel', 'trygel'].forEach(pair => {
    const row = record?.[pair];
    const buy = Number(row?.buy);
    const sell = Number(row?.sell);
    if (Number.isFinite(buy)) rates.set(`${pair.toUpperCase()}:buy`, buy);
    if (Number.isFinite(sell)) rates.set(`${pair.toUpperCase()}:sell`, sell);
  });

  const companyRows = await loadLatestRatesByCompany();
  Object.entries(PAIR_FIELD_MAP).forEach(([pair, fields]) => {
    ['buy', 'sell'].forEach(side => {
      if (rates.has(`${pair}:${side}`)) return;
      const values = Array.from(companyRows.values())
        .map(rate => Number(rate[fields[side]]))
        .filter(value => Number.isFinite(value) && value > 0);
      if (values.length) rates.set(`${pair}:${side}`, values.reduce((sum, value) => sum + value, 0) / values.length);
    });
  });

  if (!rates.size) throw new Error('Market alert rates unavailable');
  marketCache = { fetchedAt: now, rates };
  return rates;
}

function getGasComparablePrice(price) {
  const values = [price?.standardPrice, price?.price, price?.selfServicePrice, price?.onlinePrice]
    .map(Number)
    .filter(value => Number.isFinite(value) && value > 0);
  return values.length ? Math.min(...values) : NaN;
}

async function loadFuelRates() {
  const now = Date.now();
  if (now - fuelCache.fetchedAt < 55_000 && fuelCache.rates.size) {
    return fuelCache.rates;
  }

  const latestRecords = await GasPrice.aggregate([
    { $sort: { createdAt: -1 } },
    { $group: { _id: '$company', latestRecord: { $first: '$$ROOT' } } },
    { $replaceRoot: { newRoot: '$latestRecord' } }
  ]);
  const rates = new Map();
  GAS_MARKET_CATEGORIES.forEach(category => {
    const values = [];
    latestRecords.forEach(record => {
      const prices = Array.isArray(record?.prices) ? record.prices : [];
      const companyValues = prices
        .filter(price => category.match(`${price.product || ''} ${price.productEng || ''} ${price.code || ''} ${price.type || ''}`.toLowerCase()))
        .map(getGasComparablePrice)
        .filter(value => Number.isFinite(value) && value > 0);
      if (companyValues.length) values.push(Math.min(...companyValues));
    });
    if (values.length) rates.set(category.key, values.reduce((sum, value) => sum + value, 0) / values.length);
  });

  if (!rates.size) throw new Error('Fuel alert rates unavailable');
  fuelCache = { fetchedAt: now, rates };
  return rates;
}

async function loadForexRates() {
  const now = Date.now();
  if (now - forexCache.fetchedAt < 55_000 && forexCache.rates.size) {
    return forexCache.rates;
  }

  const rows = await loadSheetRows();
  const rates = new Map();

  rows.forEach(row => {
    FOREX_PAIR_COLUMNS.forEach(([pairKey, rateKey]) => {
      const pair = String(row[pairKey] || '').trim().toUpperCase();
      const rate = Number(row[rateKey]);
      if (pair && Number.isFinite(rate)) rates.set(pair, rate);
    });
  });

  forexCache = { fetchedAt: now, rates };
  return rates;
}

async function loadCryptoRates() {
  const now = Date.now();
  if (now - cryptoCache.fetchedAt < 55_000 && cryptoCache.rates.size) {
    return cryptoCache.rates;
  }

  const rates = new Map();

  try {
    const response = await axios.get('https://api.binance.com/api/v3/ticker/24hr', { timeout: 15000 });
    const rows = Array.isArray(response.data) ? response.data : [];
    rows.forEach(item => {
      const pair = String(item.symbol || '').trim().toUpperCase();
      const rate = Number(item.lastPrice);
      if (pair.endsWith('USDT') && Number.isFinite(rate)) rates.set(pair, rate);
    });
  } catch (error) {
    console.warn('Binance crypto alert source failed, using CoinGecko fallback:', error.message);
  }

  const missingFallbackPairs = Object.keys(COINGECKO_CRYPTO_IDS)
    .map(symbol => `${symbol}USDT`)
    .filter(pair => !rates.has(pair));

  if (missingFallbackPairs.length) {
    const ids = [...new Set(missingFallbackPairs.map(pair => COINGECKO_CRYPTO_IDS[pair.replace('USDT', '')]).filter(Boolean))];
    if (ids.length) {
      const response = await axios.get('https://api.coingecko.com/api/v3/simple/price', {
        timeout: 15000,
        params: {
          ids: ids.join(','),
          vs_currencies: 'usd'
        }
      });

      Object.entries(COINGECKO_CRYPTO_IDS).forEach(([symbol, id]) => {
        const rate = Number(response.data?.[id]?.usd);
        if (Number.isFinite(rate)) rates.set(`${symbol}USDT`, rate);
      });
    }
  }

  if (!rates.size) {
    throw new Error('Crypto alert rates unavailable');
  }

  cryptoCache = { fetchedAt: now, rates };
  return rates;
}

async function loadAssetRates() {
  const now = Date.now();
  if (now - assetCache.fetchedAt < 55_000 && assetCache.rates.size) {
    return assetCache.rates;
  }

  const rows = await loadSheetRows();
  const rates = new Map();

  rows.forEach(row => {
    const name = String(row.MEA || '').trim();
    const rate = parseNumber(row['Rate (MEA)']);
    if (name && Number.isFinite(rate)) rates.set(name.toUpperCase(), rate);
  });

  assetCache = { fetchedAt: now, rates };
  return rates;
}

function isTriggered(alert, currentRate) {
  if (!Number.isFinite(currentRate)) return false;
  if (alert.operator === 'pct') {
    const baseline = Number(alert.baselineRate);
    const target = Number(alert.targetPercent ?? alert.targetRate);
    if (!Number.isFinite(baseline) || baseline <= 0 || !Number.isFinite(target) || target <= 0) return false;
    return Math.abs(((currentRate - baseline) / baseline) * 100) >= target;
  }
  return alert.operator === 'gt'
    ? currentRate > alert.targetRate
    : currentRate < alert.targetRate;
}

async function loadLatestRatesByCompany() {
  const latestRates = await Rate.aggregate([
    { $sort: { createdAt: -1 } },
    { $group: { _id: '$company', latestRecord: { $first: '$$ROOT' } } },
    { $replaceRoot: { newRoot: '$latestRecord' } }
  ]);

  return latestRates.reduce((map, rate) => {
    map.set(normalizeCompanyKey(rate.company), rate);
    return map;
  }, new Map());
}

async function processRateAlerts() {
  const stats = { checked: 0, matched: 0, sent: 0, failed: 0, skippedMissingUser: 0 };
  const userEmailCache = new Map();
  let lastId = null;

  while (true) {
    const query = { status: 'active' };
    if (lastId) query._id = { $gt: lastId };

    const alerts = await RateAlert.find(query)
      .sort({ _id: 1 })
      .limit(ALERT_PROCESS_BATCH_SIZE);

    if (!alerts.length) break;
    lastId = alerts[alerts.length - 1]._id;
    stats.checked += alerts.length;

    const companyAlerts = alerts.filter(alert => (alert.alertType || 'company') === 'company');
    const officialAlerts = alerts.filter(alert => alert.alertType === 'official');
    const marketAlerts = alerts.filter(alert => alert.alertType === 'market');
    const forexAlerts = alerts.filter(alert => alert.alertType === 'forex');
    const cryptoAlerts = alerts.filter(alert => alert.alertType === 'crypto');
    const fuelAlerts = alerts.filter(alert => alert.alertType === 'fuel');
    const assetAlerts = alerts.filter(alert => alert.alertType === 'asset');
    const ratesByCompany = companyAlerts.length ? await loadLatestRatesByCompany() : new Map();
    let officialRates = new Map();
    let marketRates = new Map();
    let forexRates = new Map();
    let cryptoRates = new Map();
    let fuelRates = new Map();
    let assetRates = new Map();

    if (officialAlerts.length) {
      try {
        officialRates = await loadOfficialRates();
      } catch (error) {
        console.error('Official alert rates fetch failed:', error.message);
      }
    }
    if (marketAlerts.length) {
      try {
        marketRates = await loadMarketRates();
      } catch (error) {
        console.error('Market alert rates fetch failed:', error.message);
      }
    }
    if (forexAlerts.length) {
      try {
        forexRates = await loadForexRates();
      } catch (error) {
        console.error('FOREX alert rates fetch failed:', error.message);
      }
    }
    if (cryptoAlerts.length) {
      try {
        cryptoRates = await loadCryptoRates();
      } catch (error) {
        console.error('Crypto alert rates fetch failed:', error.message);
      }
    }
    if (assetAlerts.length) {
      try {
        assetRates = await loadAssetRates();
      } catch (error) {
        console.error('Asset alert rates fetch failed:', error.message);
      }
    }
    if (fuelAlerts.length) {
      try {
        fuelRates = await loadFuelRates();
      } catch (error) {
        console.error('Fuel alert rates fetch failed:', error.message);
      }
    }

    for (const alert of alerts) {
      const currentRate = getRateFromLoadedSources(alert, {
        officialRates,
        marketRates,
        forexRates,
        cryptoRates,
        fuelRates,
        assetRates,
        ratesByCompany
      });
      if (!isTriggered(alert, currentRate)) continue;
      stats.matched += 1;

      const userId = String(alert.userId || '');
      let userEmail = userEmailCache.get(userId);
      if (userEmail === undefined) {
        const user = await User.findById(alert.userId).select('email').lean();
        userEmail = user?.email || null;
        userEmailCache.set(userId, userEmail);
      }
      if (!userEmail) {
        stats.skippedMissingUser += 1;
        continue;
      }

      try {
        await sendRateAlertEmail({ to: userEmail, alert, currentRate });
      } catch (error) {
        stats.failed += 1;
        console.error(`Alert email send failed (${alert.alertType}:${alert.pair}):`, error.message);
        continue;
      }

      alert.status = 'triggered';
      alert.triggeredAt = new Date();
      alert.triggeredRate = currentRate;
      alert.sentTo = userEmail;
      await alert.save();
      stats.sent += 1;
    }
  }

  return stats;
}

function getRateFromLoadedSources(alert, sources) {
  if (alert.alertType === 'official') {
    return Number(sources.officialRates.get(alert.pair));
  }
  if (alert.alertType === 'market') {
    return Number(sources.marketRates.get(`${alert.pair}:${alert.side || 'sell'}`));
  }
  if (alert.alertType === 'forex') {
    return Number(sources.forexRates.get(alert.pair));
  }
  if (alert.alertType === 'crypto') {
    return Number(sources.cryptoRates.get(alert.pair));
  }
  if (alert.alertType === 'fuel') {
    return Number(sources.fuelRates.get(String(alert.pair || '').toLowerCase()));
  }
  if (alert.alertType === 'asset') {
    return Number(sources.assetRates.get(String(alert.pair || '').toUpperCase()));
  }

  const rate = sources.ratesByCompany.get(alert.companyKey);
  return rate ? getCurrentRate(rate, alert) : NaN;
}

async function resolveAlertCurrentRate(alert) {
  if (alert.alertType === 'official') {
    return Number((await loadOfficialRates()).get(alert.pair));
  }
  if (alert.alertType === 'market') {
    return Number((await loadMarketRates()).get(`${alert.pair}:${alert.side || 'sell'}`));
  }
  if (alert.alertType === 'forex') {
    return Number((await loadForexRates()).get(alert.pair));
  }
  if (alert.alertType === 'crypto') {
    return Number((await loadCryptoRates()).get(alert.pair));
  }
  if (alert.alertType === 'fuel') {
    return Number((await loadFuelRates()).get(String(alert.pair || '').toLowerCase()));
  }
  if (alert.alertType === 'asset') {
    return Number((await loadAssetRates()).get(String(alert.pair || '').toUpperCase()));
  }

  const rate = (await loadLatestRatesByCompany()).get(alert.companyKey);
  return rate ? getCurrentRate(rate, alert) : NaN;
}

module.exports = {
  PAIR_FIELD_MAP,
  getCurrentRate,
  loadAssetRates,
  loadCryptoRates,
  loadForexRates,
  normalizeCompanyKey,
  processRateAlerts,
  resolveAlertCurrentRate
};
