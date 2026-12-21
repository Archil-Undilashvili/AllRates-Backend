const GasPrice = require('../../models/GasPrice');
const { stripTags, toNumber, logSaved, logError } = require('./utils');
const { getHtmlViaGeorgia } = require('../lib/geoProxy');

const ROMPETROL_URL = 'https://www.rompetrol.ge/';
const SELF_SERVICE_RE = /თვითმომსახურ/i;

// ცხრილში ყოველ პროდუქტს მოსდევს "- ... (თვითმომსახურების სადგურებზე)" სტრიქონი —
// ის ცალკე პროდუქტი არ არის, არამედ წინა პროდუქტის თვითმომსახურების ფასია.
function parseRompetrolFuelPrices(html) {
  const priceSectionMatch = String(html).match(/<a\s+id=["']pricelist["'][^>]*><\/a>([\s\S]*?)<\/section>/i);
  if (!priceSectionMatch) throw new Error('Rompetrol price section was not found.');

  const prices = [];
  [...priceSectionMatch[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].forEach((rowMatch) => {
    const cells = [...rowMatch[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((match) => stripTags(match[1]));
    if (cells.length < 2) return;

    const name = cells[0];
    const value = toNumber(cells[1]);
    if (!name || !Number.isFinite(value) || value <= 0) return;

    if (SELF_SERVICE_RE.test(name) && /^[-–—]/.test(name) && prices.length) {
      prices[prices.length - 1].selfServicePrice = value;
      return;
    }

    prices.push({ product: name, price: value, selfServicePrice: null, currency: 'GEL' });
  });

  if (!prices.length) throw new Error('Rompetrol price rows were not found.');
  return prices;
}

async function fetchRompetrolGasPrices() {
  try {
    // Rompetrol საზღვარგარეთის სერვერს 403-ს უბრუნებს — ასეთ დროს ქართული პროქსით ვკითხულობთ.
    // ძველი "fallback" (ხელით ჩაწერილი) ფასები აღარ ინახება: ბაზაში მხოლოდ რეალური ფასი უნდა მოხვდეს.
    const html = await getHtmlViaGeorgia(ROMPETROL_URL, {
      label: 'Gas/Rompetrol',
      headers: {
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'ka-GE,ka;q=0.9,en-US;q=0.8,en;q=0.7',
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
      },
      validate: (body) => {
        try {
          const parsed = parseRompetrolFuelPrices(body);
          return parsed.length >= 3 && parsed.every((p) => p.price > 1 && p.price < 10);
        } catch (_) { return false; }
      }
    });
    const prices = parseRompetrolFuelPrices(html);

    const doc = new GasPrice({ company: 'Rompetrol', source: ROMPETROL_URL, prices });
    await doc.save();
    logSaved('Rompetrol', doc.prices.length);
    return doc;
  } catch (error) {
    logError('Rompetrol', error);
    throw error;
  }
}

module.exports = fetchRompetrolGasPrices;
module.exports.parseRompetrolFuelPrices = parseRompetrolFuelPrices;
