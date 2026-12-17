// Shared helpers for company rate scrapers.
// No external dependencies, so the parsers can be tested with plain `node --test`.

function parseNumber(value) {
  if (value === null || value === undefined) return null;
  const parsed = parseFloat(String(value).replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
}

// Turns an HTML page into one line of visible text: scripts and styles removed,
// tags replaced by spaces, common entities decoded, whitespace collapsed.
function htmlToText(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&#8382;|&#x20be;/gi, '₾')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

const RANGES = {
  usd: [1.5, 5],
  eur: [1.5, 6],
  gbp: [2, 7],
  rub: [0.005, 0.2],
  try: [0.01, 0.5]
};

function pairIsValid(buy, sell, [lo, hi]) {
  return Number.isFinite(buy) && Number.isFinite(sell) &&
    buy >= lo && buy <= hi && sell >= lo && sell <= hi &&
    buy < sell;
}

// Returns null when USD and EUR look like a real exchange-office quote,
// otherwise a short reason. Used so that empty or placeholder rows are never
// saved as a successful run.
function coreRatesProblem(rates) {
  if (!rates) return 'კურსები ვერ მოიძებნა';
  for (const cur of ['usd', 'eur']) {
    const buy = rates[`${cur}Buy`];
    const sell = rates[`${cur}Sell`];
    if (!Number.isFinite(buy) || !Number.isFinite(sell)) {
      return `${cur.toUpperCase()} კურსი ცარიელია (${buy}/${sell})`;
    }
    if (buy === sell) {
      return `${cur.toUpperCase()} ყიდვა და გაყიდვა ერთნაირია (${buy}), სავარაუდოდ ეროვნული ბანკის კურსია`;
    }
    if (!pairIsValid(buy, sell, RANGES[cur])) {
      return `${cur.toUpperCase()} კურსი არარეალურია (${buy}/${sell})`;
    }
  }
  return null;
}

// Drops optional currencies (GBP, RUB, TRY) that are missing or look wrong,
// so one bad side currency doesn't block USD/EUR.
function cleanOptionalRates(rates) {
  const out = { ...rates };
  for (const cur of ['gbp', 'rub', 'try']) {
    const buy = out[`${cur}Buy`];
    const sell = out[`${cur}Sell`];
    if (!pairIsValid(buy, sell, RANGES[cur])) {
      out[`${cur}Buy`] = null;
      out[`${cur}Sell`] = null;
    }
  }
  return out;
}

function round6(n) {
  return Math.round(n * 1e6) / 1e6;
}

function emptyRates() {
  return {
    usdBuy: null, usdSell: null,
    eurBuy: null, eurSell: null,
    gbpBuy: null, gbpSell: null,
    rubBuy: null, rubSell: null,
    tryBuy: null, trySell: null
  };
}

// Giro: https://giro.ge/api/currency (the same JSON giro.ge's own page uses).
// Shape: { success, data: { currency: { createdAt, rates: [{ code, quantity, buy, sell }] } } }
// Rates are per `quantity` units (RUB per 100), so they are divided down to 1 unit.
function parseGiroApi(json) {
  const rates = emptyRates();
  const list = json && json.data && json.data.currency && json.data.currency.rates;
  if (!Array.isArray(list)) return rates;

  for (const row of list) {
    if (!row || !row.code) continue;
    const code = String(row.code).toUpperCase();
    const key = { USD: 'usd', EUR: 'eur', GBP: 'gbp', RUB: 'rub', TRY: 'try' }[code];
    if (!key) continue;
    const q = parseNumber(row.quantity) || 1;
    const buy = parseNumber(row.buy);
    const sell = parseNumber(row.sell);
    rates[`${key}Buy`] = buy === null ? null : round6(buy / q);
    rates[`${key}Sell`] = sell === null ? null : round6(sell / q);
  }
  return rates;
}

// Is Bank: https://isbank.ge/en/ shows an "Exchange rates" block where each
// currency reads "USD Buy 2.5790 Sell 2.6390" as visible text.
function parseIsBankHtml(html) {
  const text = htmlToText(html);
  const rates = emptyRates();
  for (const [code, key] of [['USD', 'usd'], ['EUR', 'eur'], ['GBP', 'gbp'], ['RUB', 'rub'], ['TRY', 'try']]) {
    const m = text.match(new RegExp(`\\b${code}\\s*Buy\\s*:?\\s*([\\d.,]+)\\s*Sell\\s*:?\\s*([\\d.,]+)`, 'i'));
    if (m) {
      rates[`${key}Buy`] = parseNumber(m[1]);
      rates[`${key}Sell`] = parseNumber(m[2]);
    }
  }
  return rates;
}

// Alpha Express: https://alphaexpress.ge/ shows a small table whose visible
// text reads "USD 2.5919 ₾ 2.5919 ₾" (buy, then sell).
function parseAlphaExpressHtml(html) {
  const text = htmlToText(html);
  const rates = emptyRates();
  for (const [code, key] of [['USD', 'usd'], ['EUR', 'eur']]) {
    const m = text.match(new RegExp(`\\b${code}\\s*([\\d.,]+)\\s*₾?\\s*([\\d.,]+)\\s*₾`));
    if (m) {
      rates[`${key}Buy`] = parseNumber(m[1]);
      rates[`${key}Sell`] = parseNumber(m[2]);
    }
  }
  return rates;
}

module.exports = {
  parseNumber,
  htmlToText,
  coreRatesProblem,
  cleanOptionalRates,
  emptyRates,
  parseGiroApi,
  parseIsBankHtml,
  parseAlphaExpressHtml
};
