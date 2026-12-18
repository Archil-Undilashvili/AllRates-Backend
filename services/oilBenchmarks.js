const axios = require('axios');
const OilBenchmarkPrice = require('../models/OilBenchmarkPrice');

const HISTORY_START = process.env.OIL_HISTORY_START || '2021-01-01';
const EIA_CSV = {
  BRENT: 'https://raw.githubusercontent.com/datasets/oil-prices/main/data/brent-daily.csv',
  WTI: 'https://raw.githubusercontent.com/datasets/oil-prices/main/data/wti-daily.csv'
};
const OILPRICEAPI_BASE = 'https://api.oilpriceapi.com/v1/prices';
const FUTURES_CODES = { BRENT: 'BRENT_CRUDE_USD', WTI: 'WTI_USD' };

function parseEiaCsv(text, fromDate = HISTORY_START) {
  return String(text || '').split(/\r?\n/).slice(1).map((line) => {
    const [date, price] = line.split(',');
    return { date: (date || '').trim(), price: Number(price) };
  }).filter((row) => /^\d{4}-\d{2}-\d{2}$/.test(row.date) && row.date >= fromDate && Number.isFinite(row.price) && row.price > 0);
}

function parseOilPriceApiDaily(payload) {
  const prices = payload?.data?.prices;
  if (!Array.isArray(prices)) return [];
  const byDate = new Map();
  prices.forEach((item) => {
    const date = String(item.as_of || item.created_at || '').slice(0, 10);
    const price = Number(item.price);
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(price) && price > 0) byDate.set(date, price);
  });
  return [...byDate.entries()].map(([date, price]) => ({ date, price })).sort((a, b) => a.date.localeCompare(b.date));
}

async function upsertRows(benchmark, kind, source, sourceCode, rows) {
  if (!rows.length) return 0;
  const ops = rows.map((row) => ({
    updateOne: {
      filter: { benchmark, kind, date: row.date },
      update: { $set: { price: row.price, source, sourceCode } },
      upsert: true
    }
  }));
  const result = await OilBenchmarkPrice.bulkWrite(ops, { ordered: false });
  return (result.upsertedCount || 0) + (result.modifiedCount || 0);
}

// EIA spot: მთელი ისტორია HISTORY_START-დან (იდემპოტენტურია — ხელახლა გაშვება მხოლოდ ახალს ამატებს)
async function syncSpotFromEia() {
  const summary = {};
  for (const benchmark of Object.keys(EIA_CSV)) {
    const response = await axios.get(EIA_CSV[benchmark], { timeout: 30000, responseType: 'text' });
    const rows = parseEiaCsv(response.data);
    summary[benchmark] = { rows: rows.length, changed: await upsertRows(benchmark, 'spot', 'eia', benchmark === 'BRENT' ? 'RBRTE' : 'RWTC', rows), last: rows.at(-1)?.date };
  }
  return summary;
}

// ფიუჩერსები OilPriceAPI-დან: period = 'past_year' (პირველი შევსება) ან 'past_week' (ყოველდღიური)
async function syncFuturesFromOilPriceApi(period = 'past_week') {
  const key = process.env.OILPRICEAPI_KEY;
  if (!key) throw new Error('OILPRICEAPI_KEY არ არის მითითებული');
  const summary = {};
  for (const [benchmark, code] of Object.entries(FUTURES_CODES)) {
    const response = await axios.get(`${OILPRICEAPI_BASE}/${period}`, {
      params: { by_code: code, interval: 'daily' },
      headers: { Authorization: `Token ${key}` },
      timeout: 30000
    });
    const rows = parseOilPriceApiDaily(response.data);
    summary[benchmark] = { rows: rows.length, changed: await upsertRows(benchmark, 'futures', 'oilpriceapi', code, rows), last: rows.at(-1)?.date };
  }
  return summary;
}

// გაშვებისას: თუ ბაზა ცარიელია — სრული შევსება; ყოველდღე — მხოლოდ ბოლო დღეები
async function runOilBenchmarkSync(trigger = 'cron') {
  try {
    const hasFutures = await OilBenchmarkPrice.exists({ kind: 'futures' });
    const spot = await syncSpotFromEia();
    const futures = await syncFuturesFromOilPriceApi(hasFutures ? 'past_week' : 'past_year');
    console.log(`🛢️ Brent/WTI სინქრონიზაცია (${trigger}):`, JSON.stringify({ spot, futures }));
  } catch (error) {
    console.error(`❌ Brent/WTI სინქრონიზაციის შეცდომა (${trigger}):`, error.response?.status || '', error.message);
  }
}

module.exports = { runOilBenchmarkSync, syncSpotFromEia, syncFuturesFromOilPriceApi, parseEiaCsv, parseOilPriceApiDaily };
