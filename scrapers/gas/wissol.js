const GasPrice = require('../../models/GasPrice');
const { getHtml, stripTags, toNumber, logSaved, logError } = require('./utils');

const WISSOL_URL = 'https://wissol.ge/ka/fuel-prices';

// საიტზე სტრიქონები ორნაირია: <button class="prices_row"> (საწვავი) და <div class="prices_row"> (მაგ. ელ. ენერგია).
// ამიტომ ვჭრით HTML-ს ყოველი prices_row-ის დასაწყისიდან შემდეგამდე და თითოეულს ცალკე ვკითხულობთ.
function parseWissolFuelPrices(html) {
  const pageHtml = String(html);
  const starts = [...pageHtml.matchAll(/<(?:button|div)\b[^>]*class=["'][^"']*\bprices_row\b[^"']*["'][^>]*>/gi)].map((m) => m.index);

  const rows = starts.map((start, index) => {
    const end = index + 1 < starts.length ? starts[index + 1] : Math.min(pageHtml.length, start + 3000);
    let rowHtml = pageHtml.slice(start, end);
    const closeButton = rowHtml.indexOf('</button>');
    if (closeButton !== -1) rowHtml = rowHtml.slice(0, closeButton);

    const productMatch = rowHtml.match(/class=["'][^"']*horizontal-text-wrapper[^"']*["'][^>]*>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/i);
    const priceMatches = [...rowHtml.matchAll(/<p\b[^>]*class=["']([^"']*\bprices_price\b[^"']*)["'][^>]*>([\s\S]*?)<\/p>/gi)].slice(0, 2);
    if (!productMatch || !priceMatches.length) return null;

    const product = stripTags(productMatch[1]);
    const standardMatch = priceMatches.find((match) => !match[1].includes('is-self-service'));
    const selfServiceMatch = priceMatches.find((match) => match[1].includes('is-self-service'));
    const isElectricity = /ელ\.?\s*ენერგ|electric/i.test(product);
    // „ვისოლ გაზი“ ბუნებრივი აირია (CNG) და არა თხევადი (LPG).
    const isCng = !isElectricity && /გაზი|cng/i.test(product);

    return {
      product,
      ...(isElectricity ? { type: 'ELECTRICITY', details: { unit: 'kWh' } } : {}),
      ...(isCng ? { productEng: 'CNG', code: 'CNG', type: 'CNG' } : {}),
      standardPrice: standardMatch ? toNumber(stripTags(standardMatch[2])) : null,
      selfServicePrice: selfServiceMatch ? toNumber(stripTags(selfServiceMatch[2])) : null,
      currency: 'GEL'
    };
  })
    .filter(Boolean)
    .filter((row, index, all) => all.findIndex((item) => item.product === row.product) === index);

  if (!rows.length) throw new Error('Wissol price rows were not found.');
  return rows;
}

async function fetchWissolGasPrices() {
  try {
    const html = await getHtml(WISSOL_URL);
    const prices = parseWissolFuelPrices(html);

    const doc = new GasPrice({
      company: 'Wissol',
      source: WISSOL_URL,
      prices
    });

    await doc.save();
    logSaved('Wissol', doc.prices.length);
    return doc;
  } catch (error) {
    logError('Wissol', error);
    throw error;
  }
}

module.exports = fetchWissolGasPrices;
module.exports.parseWissolFuelPrices = parseWissolFuelPrices;
