const express = require('express');
const router = express.Router();
const GasPrice = require('../models/GasPrice');
const fetchAllGasPrices = require('../scrapers/gas');

const EXPECTED_GAS_COMPANIES = ['Gulf', 'Wissol', 'Socar', 'Rompetrol', 'Lukoil', 'Portal', 'Connect', 'Neogas'];
const GAS_REFRESH_INTERVAL_MS = 23 * 60 * 60 * 1000;
const GAS_MARKET_SUMMARY_CACHE_MS = 5 * 60 * 1000;

let gasMarketSummaryCache = {
  expiresAt: 0,
  payload: null
};

const GAS_MARKET_CATEGORIES = [
  {
    key: 'super',
    label: 'სუპერი',
    match: (text) => (text.includes('სუპერ') || text.includes('super')) && !text.includes('premium') && !text.includes('პრემიუმ')
  },
  {
    key: 'premium',
    label: 'პრემიუმი',
    match: (text) => text.includes('პრემიუმ') || text.includes('premium') || text.includes('avangard')
  },
  {
    key: 'regular',
    label: 'რეგულარი',
    match: (text) => text.includes('რეგულარ') || text.includes('regular')
  },
  {
    key: 'diesel',
    label: 'დიზელი',
    match: (text) => text.includes('დიზელ') || text.includes('diesel')
  },
  {
    key: 'lpg',
    label: 'თხევადი გაზი',
    match: (text) => (text.includes('lpg') || text.includes('თხევად') || text.includes('გაზი') || text.includes('აირი')) && !text.includes('ბუნებრივ') && !text.includes('cng')
  }
];

function isForceRefresh(req) {
  return ['1', 'true', 'yes'].includes(String(req.query.force || '').toLowerCase());
}

async function getLatestGasSnapshot() {
  return GasPrice.aggregate([
    { $sort: { createdAt: -1 } },
    { $group: { _id: '$company', latestRecord: { $first: '$$ROOT' } } },
    { $replaceRoot: { newRoot: '$latestRecord' } },
    { $sort: { company: 1 } }
  ]);
}

function getGasPrimaryPrice(price) {
  if (price.standardPrice !== null && price.standardPrice !== undefined) return Number(price.standardPrice);
  if (price.price !== null && price.price !== undefined) return Number(price.price);
  return NaN;
}

// საშუალოები ცალ-ცალკე ითვლება ორი ფასის ტიპისთვის:
//  - standard: ძირითადი (სტანდარტული) ფასი
//  - selfService: თვითმომსახურების ფასი (მხოლოდ იმ კომპანიებზე, ვისაც აქვს)
// ონლაინ/ბარათის ფასები საშუალოში არ ერევა, რომ სხვადასხვა ტიპის ფასები ერთმანეთს არ შეედაროს.
const GAS_PRICE_MODES = ['standard', 'selfService'];
// კომპანიის ბოლო ჩანაწერი საშუალოში ითვლება მაქსიმუმ 7 დღე — თუ სკრეპერი დიდხანს ფუჭდება, ძველი ფასი აღარ ერევა
const GAS_STALE_RECORD_MS = 7 * 24 * 60 * 60 * 1000;
// ცვლილება ითვლება წინა დღის ჩანაწერთან (არანაკლებ 20 საათით ადრე), არა იმავე დღის ხელახალ განახლებასთან
const GAS_PREVIOUS_MIN_GAP_MS = 20 * 60 * 60 * 1000;

function isGasFallbackPrice(record, price) {
  return Boolean(record?.fallback || record?.details?.fallback || price?.fallback || price?.details?.fallback);
}

function getGasModePrice(price, mode = 'standard') {
  if (mode === 'selfService') {
    const value = Number(price?.selfServicePrice);
    return Number.isFinite(value) && value > 0 ? value : NaN;
  }
  const value = getGasPrimaryPrice(price || {});
  return Number.isFinite(value) && value > 0 ? value : NaN;
}

function calculateGasCategoryAverage(records, category, mode = 'standard') {
  const companyBestPrices = [];

  records.forEach((record) => {
    const companyBestPrice = getGasCategoryCompanyBestPrice(record, category, mode);
    if (Number.isFinite(companyBestPrice) && companyBestPrice > 0) companyBestPrices.push(companyBestPrice);
  });

  return {
    average: companyBestPrices.length
      ? companyBestPrices.reduce((sum, value) => sum + value, 0) / companyBestPrices.length
      : null,
    count: companyBestPrices.length
  };
}

// კომპანიის კატეგორიაში ყველაზე იაფი პროდუქტის ფასი მოცემული ტიპით (მაგ. Connect-ის ორი დიზელიდან იაფი)
function getGasCategoryCompanyBestPrice(record, category, mode = 'standard') {
  const prices = Array.isArray(record?.prices) ? record.prices : [];
  const companyCategoryPrices = prices
    .filter((price) => !isGasFallbackPrice(record, price))
    .filter((price) => category.match(`${price.product || ''} ${price.productEng || ''} ${price.code || ''} ${price.type || ''}`.toLowerCase()))
    .map((price) => getGasModePrice(price, mode))
    .filter((value) => Number.isFinite(value) && value > 0);

  return companyCategoryPrices.length ? Math.min(...companyCategoryPrices) : null;
}

function calculateGasComparableChange(companyPairs, category, mode = 'standard') {
  const currentComparable = [];
  const previousComparable = [];

  companyPairs.forEach((group) => {
    const [latestRecord, previousRecord] = Array.isArray(group.records) ? group.records : [];
    if (!latestRecord || !previousRecord) return;

    const currentPrice = getGasCategoryCompanyBestPrice(latestRecord, category, mode);
    const previousPrice = getGasCategoryCompanyBestPrice(previousRecord, category, mode);
    if (!Number.isFinite(currentPrice) || !Number.isFinite(previousPrice) || previousPrice <= 0) return;

    currentComparable.push(currentPrice);
    previousComparable.push(previousPrice);
  });

  if (!currentComparable.length || !previousComparable.length) {
    return {
      currentAverage: null,
      previousAverage: null,
      changePercent: null,
      comparableCount: 0
    };
  }

  const currentAverage = currentComparable.reduce((sum, value) => sum + value, 0) / currentComparable.length;
  const previousAverage = previousComparable.reduce((sum, value) => sum + value, 0) / previousComparable.length;

  return {
    currentAverage,
    previousAverage,
    changePercent: ((currentAverage - previousAverage) / previousAverage) * 100,
    comparableCount: currentComparable.length
  };
}

function buildGasMarketSummaryFromCompanyPairs(companyPairs) {
  const latestRecords = [];
  const previousRecords = [];

  companyPairs.forEach((group) => {
    const [latestRecord, previousRecord] = Array.isArray(group.records) ? group.records : [];
    if (latestRecord) latestRecords.push(latestRecord);
    if (previousRecord) previousRecords.push(previousRecord);
  });

  const latestUpdatedAt = latestRecords.reduce((latest, record) => {
    const recordDate = new Date(record.createdAt || record.fetchedAt || 0);
    return !latest || recordDate > latest ? recordDate : latest;
  }, null);

  const summarize = (category, mode) => {
    const current = calculateGasCategoryAverage(latestRecords, category, mode);
    const previous = calculateGasCategoryAverage(previousRecords, category, mode);
    const comparable = calculateGasComparableChange(companyPairs, category, mode);
    return {
      average: current.average,
      previousAverage: comparable.previousAverage,
      changePercent: comparable.changePercent,
      count: current.count,
      previousCount: previous.count,
      comparableCount: comparable.comparableCount
    };
  };

  return {
    updatedAt: latestUpdatedAt ? latestUpdatedAt.toISOString() : new Date().toISOString(),
    priceType: 'standard',
    categories: GAS_MARKET_CATEGORIES.map((category) => ({
      key: category.key,
      label: category.label,
      ...summarize(category, 'standard'),
      selfService: summarize(category, 'selfService')
    }))
  };
}

// თითო კომპანიისთვის: ბოლო ჩანაწერი (თუ 7 დღეზე ძველი არ არის) და წინა დღის ჩანაწერი
function pickGasCompanyPairs(groups, now = Date.now()) {
  return (Array.isArray(groups) ? groups : []).map((group) => {
    const records = (group.records || [])
      .slice()
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    const latest = records[0];
    if (!latest || now - new Date(latest.createdAt).getTime() > GAS_STALE_RECORD_MS) {
      return { company: group.company || group._id, records: [] };
    }
    const latestTime = new Date(latest.createdAt).getTime();
    const previous = records.find((record) => latestTime - new Date(record.createdAt).getTime() >= GAS_PREVIOUS_MIN_GAP_MS);
    return { company: group.company || group._id, records: previous ? [latest, previous] : [latest] };
  });
}

async function getGasMarketSummary() {
  const now = Date.now();
  if (gasMarketSummaryCache.payload && gasMarketSummaryCache.expiresAt > now) {
    return gasMarketSummaryCache.payload;
  }

  // ბოლო 9 დღის ჩანაწერები საკმარისია: ბოლო ჩანაწერი 7 დღემდე + წინა დღე
  const since = new Date(now - GAS_STALE_RECORD_MS - 2 * 24 * 60 * 60 * 1000);
  const groups = await GasPrice.aggregate([
    { $match: { createdAt: { $gte: since } } },
    { $sort: { company: 1, createdAt: -1 } },
    { $project: { company: 1, prices: 1, createdAt: 1, fetchedAt: 1 } },
    { $group: { _id: '$company', records: { $push: '$$ROOT' } } },
    { $project: { company: '$_id', records: 1 } }
  ]);

  const payload = buildGasMarketSummaryFromCompanyPairs(pickGasCompanyPairs(groups, now));
  gasMarketSummaryCache = {
    expiresAt: now + GAS_MARKET_SUMMARY_CACHE_MS,
    payload
  };

  return payload;
}

function getGasRefreshDecision(latestGasPrices, force = false) {
  if (force) return { shouldRefresh: true, reason: 'forced' };
  if (!latestGasPrices.length) return { shouldRefresh: true, reason: 'empty-cache' };

  const existingCompanies = new Set(latestGasPrices.map((record) => record.company));
  const missingCompanies = EXPECTED_GAS_COMPANIES.filter((company) => !existingCompanies.has(company));
  if (missingCompanies.length) {
    return { shouldRefresh: true, reason: 'missing-companies', missingCompanies };
  }

  const newestRecord = latestGasPrices.reduce((newest, record) => {
    const recordTime = new Date(record.createdAt || record.date || 0).getTime();
    const newestTime = newest ? new Date(newest.createdAt || newest.date || 0).getTime() : 0;
    return recordTime > newestTime ? record : newest;
  }, null);

  const lastUpdatedAt = newestRecord ? new Date(newestRecord.createdAt || newestRecord.date) : null;
  const ageMs = lastUpdatedAt ? Date.now() - lastUpdatedAt.getTime() : Infinity;

  return {
    shouldRefresh: ageMs >= GAS_REFRESH_INTERVAL_MS,
    reason: ageMs >= GAS_REFRESH_INTERVAL_MS ? 'stale-cache' : 'fresh-cache',
    lastUpdatedAt,
    nextRefreshAfter: lastUpdatedAt ? new Date(lastUpdatedAt.getTime() + GAS_REFRESH_INTERVAL_MS) : null
  };
}

// GET /api/gas/latest
// აბრუნებს ყველა კომპანიის ბოლო შენახულ საწვავის ფასებს.
router.get('/latest', async (req, res) => {
  try {
    const latestGasPrices = await getLatestGasSnapshot();

    res.json(latestGasPrices);
  } catch (error) {
    console.error('API შეცდომა (latest gas prices):', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// GET /api/gas/market-summary
// აბრუნებს მთავარ გვერდზე გამოსატან საწვავის საშუალო ფასებს და წინა snapshot-თან ცვლილებას.
router.get('/market-summary', async (req, res) => {
  try {
    const summary = await getGasMarketSummary();
    res.json(summary);
  } catch (error) {
    console.error('API შეცდომა (gas market summary):', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

async function refreshGasPrices(req, res) {
  try {
    const latestGasPrices = await getLatestGasSnapshot();
    const decision = getGasRefreshDecision(latestGasPrices, isForceRefresh(req));

    if (!decision.shouldRefresh) {
      return res.json({
        message: 'Gas prices are fresh; refresh skipped',
        skipped: true,
        reason: decision.reason,
        lastUpdatedAt: decision.lastUpdatedAt,
        nextRefreshAfter: decision.nextRefreshAfter,
        records: latestGasPrices
      });
    }

    const savedRecords = await fetchAllGasPrices();
    gasMarketSummaryCache = { expiresAt: 0, payload: null };

    res.json({
      message: 'Gas prices refreshed',
      skipped: false,
      reason: decision.reason,
      savedCount: savedRecords.length,
      companies: savedRecords.map((record) => record.company),
      failedCount: savedRecords.failures ? savedRecords.failures.length : 0,
      failures: savedRecords.failures || [],
      records: savedRecords
    });
  } catch (error) {
    console.error('API შეცდომა (refresh gas prices):', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
}

// POST /api/gas/refresh
// ხელით უშვებს ყველა gas scraper-ს და ახალ ჩანაწერებს ინახავს MongoDB-ში.
router.post('/refresh', refreshGasPrices);

// GET /api/gas/refresh
// cron-job.org-ისთვის მარტივი URL. ხშირად გამოძახების შემთხვევაშიც რეალური refresh დღეში ერთხელ გაეშვება.
router.get('/refresh', refreshGasPrices);

// GET /api/gas/health
// მსუბუქი wake endpoint, თუ მხოლოდ სერვერის გაღვიძება გვინდა მონაცემების განახლების გარეშე.
router.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'gas-api', checkedAt: new Date().toISOString() });
});

// ---- საწვავის ანალიტიკა (analytics გვერდის გრაფიკისთვის) ----
const GAS_ANALYTICS_MAX_DAYS = 3650; // "ყველა" პერიოდი
const GAS_ANALYTICS_CACHE_MS = 10 * 60 * 1000;
const gasAnalyticsCache = new Map();

function tbilisiDayKey(value) {
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return null;
  return new Date(time + 4 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function normalizeGasProductName(name) {
  return String(name || '').replace(/\s+/g, ' ').trim();
}

function gasProductKey(company, productName) {
  let hash = 5381;
  const text = productName.toLowerCase();
  for (let i = 0; i < text.length; i++) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  return `${String(company).toUpperCase().replace(/[^A-Z0-9]/g, '')}-${hash.toString(36).toUpperCase()}`;
}

// records: GasPrice ჩანაწერები (ნებისმიერი თანმიმდევრობით).
// აბრუნებს: საბაზრო საშუალოებს კატეგორიების მიხედვით + თითო კომპანიის თითო პროდუქტის დღიურ ფასს.
function buildGasAnalytics(records, options = {}) {
  // თითო კომპანიისთვის თითო დღეზე ვიღებთ იმ დღის ბოლო ჩანაწერს
  const byDay = new Map();
  (Array.isArray(records) ? records : []).forEach((record) => {
    const day = tbilisiDayKey(record.createdAt || record.fetchedAt);
    if (!day || !record.company) return;
    if (!byDay.has(day)) byDay.set(day, new Map());
    const companies = byDay.get(day);
    const existing = companies.get(record.company);
    if (!existing || new Date(record.createdAt) > new Date(existing.createdAt)) companies.set(record.company, record);
  });

  const allDays = [...byDay.keys()].sort();
  const days = options.fromDay ? allDays.filter((day) => day >= options.fromDay) : allDays;
  const series = [];

  // საბაზრო საშუალოსთვის: თუ კომპანიის სკრეპერი რომელიმე დღეს ვერ მუშაობდა, ვიყენებთ მის ბოლო ცნობილ
  // ფასს (მაქსიმუმ 7 დღე), რომ ერთი კომპანიის გამოტოვებამ საშუალო ხელოვნურად არ გადახტუნოს.
  const marketRecordsByDay = new Map();
  const lastKnown = new Map();
  const dayMs = (day) => Date.parse(`${day}T00:00:00Z`);
  allDays.forEach((day) => {
    byDay.get(day).forEach((record, company) => lastKnown.set(company, { day, record }));
    const active = [...lastKnown.values()]
      .filter((item) => dayMs(day) - dayMs(item.day) <= GAS_STALE_RECORD_MS)
      .map((item) => item.record);
    marketRecordsByDay.set(day, active);
  });

  GAS_MARKET_CATEGORIES.forEach((category) => {
    const points = [];
    days.forEach((day) => {
      const { average, count } = calculateGasCategoryAverage(marketRecordsByDay.get(day), category, 'standard');
      if (Number.isFinite(average) && average > 0) {
        points.push({ timestamp: `${day}T00:00:00.000Z`, price: Number(average.toFixed(3)), count });
      }
    });
    if (points.length) {
      series.push({ key: `MARKET-${category.key.toUpperCase()}`, group: 'market', company: null, label: category.label, points });
    }
  });

  const productSeries = new Map();
  days.forEach((day) => {
    byDay.get(day).forEach((record, company) => {
      const seenToday = new Set();
      (Array.isArray(record.prices) ? record.prices : []).forEach((price) => {
        const name = normalizeGasProductName(price.product);
        const value = getGasPrimaryPrice(price);
        if (!name || !Number.isFinite(value) || value <= 0 || isGasFallbackPrice(record, price)) return;
        const key = gasProductKey(company, name);
        if (seenToday.has(key)) return;
        seenToday.add(key);
        if (!productSeries.has(key)) productSeries.set(key, { key, group: 'company', company, label: name, points: [] });
        productSeries.get(key).points.push({ timestamp: `${day}T00:00:00.000Z`, price: value });
      });
    });
  });

  const companyOrder = EXPECTED_GAS_COMPANIES;
  [...productSeries.values()]
    .sort((a, b) => (companyOrder.indexOf(a.company) - companyOrder.indexOf(b.company)) || a.label.localeCompare(b.label, 'ka'))
    .forEach((item) => series.push(item));

  return {
    from: days[0] ? `${days[0]}T00:00:00.000Z` : null,
    to: days.length ? `${days[days.length - 1]}T00:00:00.000Z` : null,
    currency: 'GEL',
    series
  };
}

// GET /api/gas/analytics?days=30
// აბრუნებს საწვავის ფასების დღიურ ისტორიას: საბაზრო საშუალოები კატეგორიებით + კომპანიების პროდუქტები.
router.get('/analytics', async (req, res) => {
  try {
    const days = Math.min(Math.max(Math.round(Number(req.query.days) || 30), 1), GAS_ANALYTICS_MAX_DAYS);
    const cached = gasAnalyticsCache.get(days);
    if (cached && cached.expiresAt > Date.now()) return res.json(cached.payload);

    const since = new Date(Date.now() - (days + 1) * 24 * 60 * 60 * 1000);
    // +7 დღე უკან, რომ პერიოდის დასაწყისშიც ჰქონდეს საშუალოს კომპანიების ბოლო ცნობილი ფასები
    const lookback = new Date(since.getTime() - GAS_STALE_RECORD_MS);
    const records = await GasPrice.find({ createdAt: { $gte: lookback } })
      .select('company prices createdAt fetchedAt')
      .lean();

    const payload = { days, ...buildGasAnalytics(records, { fromDay: tbilisiDayKey(since) }) };
    gasAnalyticsCache.set(days, { expiresAt: Date.now() + GAS_ANALYTICS_CACHE_MS, payload });
    res.json(payload);
  } catch (error) {
    console.error('API შეცდომა (gas analytics):', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// GET /api/gas/history?company=Gulf&limit=20
// აბრუნებს საწვავის ფასების ბოლო ისტორიას, სურვილისამებრ კომპანიის ფილტრით.
router.get('/history', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const filter = req.query.company ? { company: String(req.query.company) } : {};
    const history = await GasPrice.find(filter).sort({ createdAt: -1 }).limit(limit);

    res.json(history);
  } catch (error) {
    console.error('API შეცდომა (gas history):', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

module.exports = router;
module.exports.buildGasAnalytics = buildGasAnalytics;
module.exports.buildGasMarketSummaryFromCompanyPairs = buildGasMarketSummaryFromCompanyPairs;
module.exports.pickGasCompanyPairs = pickGasCompanyPairs;
