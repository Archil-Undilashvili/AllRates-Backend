const GasPrice = require('../../models/GasPrice');
const { getHtml, stripTags, toNumber, logSaved, logError } = require('./utils');

const GULF_URL = 'https://gulf.ge/ge/fuel_prices';

// ცხრილში ორი ქსელია: Gulf (td.g_col) და Gulf+ (td.gp_col). Gulf+ გალფის თვითმომსახურების ქსელია
// (gulfplus.ge), ამიტომ Gulf+-ის ფასს ვინახავთ იმავე პროდუქტის selfServicePrice-ად.
function parseGulfFuelPrices(html) {
  const visibleHtml = String(html).replace(/<!--[\s\S]*?-->/g, '');
  const headerMatch = visibleHtml.match(/<tr[^>]*class=["'][^"']*prices_header[^"']*["'][^>]*>([\s\S]*?)<\/tr>/i);
  if (!headerMatch) throw new Error('Gulf price table header was not found.');
  const rowMatch = visibleHtml.match(/<tr[^>]*class=["'][^"']*prices_cnt[^"']*["'][^>]*>([\s\S]*?)<\/tr>/i);
  if (!rowMatch) throw new Error('Gulf latest price row was not found.');

  const readCells = (rowHtml) => [...rowHtml.matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/gi)].map((m) => {
    const cls = (m[1].match(/class=["']([^"']*)["']/i) || [])[1] || '';
    const normal = m[2].match(/<span[^>]*class=["']normal["'][^>]*>([\s\S]*?)<\/span>/i);
    return { network: /\bgp_col\b/.test(cls) ? 'Gulf+' : /\bg_col\b/.test(cls) ? 'Gulf' : null, text: stripTags(normal ? normal[1] : m[2]) };
  });

  const headers = readCells(headerMatch[1]);
  const cells = readCells(rowMatch[1]);
  const latestDate = cells[0] ? cells[0].text : null;
  const normalize = (name) => String(name || '').toLowerCase().replace(/\s+/g, ' ').trim();

  const prices = [];
  const selfService = [];
  headers.forEach((header, index) => {
    if (!header.network || !header.text) return;
    const value = toNumber(cells[index] && cells[index].text);
    if (!Number.isFinite(value) || value <= 0) return;
    if (header.network === 'Gulf') prices.push({ product: header.text, price: value, selfServicePrice: null, currency: 'GEL' });
    else selfService.push({ name: header.text, value });
  });

  selfService.forEach((item, index) => {
    const target = prices.find((price) => normalize(price.product) === normalize(item.name)) || prices[index];
    if (target && target.selfServicePrice === null) {
      target.selfServicePrice = item.value;
      target.details = { selfServiceNetwork: 'Gulf+' };
    }
  });

  if (!prices.length) throw new Error('Gulf price cells were not found.');
  return { latestDate, prices };
}

async function fetchGulfGasPrices() {
  try {
    const html = await getHtml(GULF_URL);
    const parsed = parseGulfFuelPrices(html);

    const doc = new GasPrice({
      company: 'Gulf',
      source: GULF_URL,
      latestDate: parsed.latestDate,
      prices: parsed.prices
    });

    await doc.save();
    logSaved('Gulf', doc.prices.length);
    return doc;
  } catch (error) {
    logError('Gulf', error);
    throw error;
  }
}

module.exports = fetchGulfGasPrices;
module.exports.parseGulfFuelPrices = parseGulfFuelPrices;
