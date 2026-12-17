// Run with: node --test
// Fixtures rebuilt from the live pages as seen on 17 Dec 2026.
const test = require('node:test');
const assert = require('node:assert');
const p = require('../scrapers/lib/rateParsers');

test('Giro API: per-unit rates, RUB divided by 100', () => {
  const json = {
    success: true,
    data: { currency: { createdAt: '2026-12-17T06:00:00Z', rates: [
      { code: 'USD', quantity: 1, buy: '2.5840', sell: '2.5890' },
      { code: 'EUR', quantity: 1, buy: '2.7650', sell: '2.7750' },
      { code: 'GBP', quantity: 1, buy: '3.2850', sell: '3.3350' },
      { code: 'RUB', quantity: 100, buy: '2.9500', sell: '3.0000' },
      { code: 'TRY', quantity: 1, buy: '0.0495', sell: '0.0520' },
      { code: 'AMD', quantity: 1000, buy: '6.9000', sell: '7.1000' }
    ] } }
  };
  const r = p.parseGiroApi(json);
  assert.strictEqual(r.usdBuy, 2.584);
  assert.strictEqual(r.eurSell, 2.775);
  assert.strictEqual(r.rubBuy, 0.0295);
  assert.strictEqual(r.trySell, 0.052);
  assert.strictEqual(p.coreRatesProblem(r), null);
});

test('Giro API: empty or failed response is rejected, never saved', () => {
  assert.notStrictEqual(p.coreRatesProblem(p.parseGiroApi({ success: false })), null);
  assert.notStrictEqual(p.coreRatesProblem(p.parseGiroApi(null)), null);
  assert.notStrictEqual(p.coreRatesProblem(p.parseGiroApi({ data: { currency: { rates: [] } } })), null);
});

test('Is Bank: reads the Exchange rates block', () => {
  const html = `<section><h2>Exchange rates</h2><p>As of: 2026-12-17T06:05:27.958Z (UTC)</p>
    <article><h3>USD</h3><dl><div><dt>Buy</dt><dd>2.5790</dd></div><div><dt>Sell</dt><dd>2.6390</dd></div></dl></article>
    <article><h3>EUR</h3><dl><div><dt>Buy</dt><dd>2.7350</dd></div><div><dt>Sell</dt><dd>2.8370</dd></div></dl></article>
    <article><h3>TRY</h3><dl><div><dt>Buy</dt><dd>0.0500</dd></div><div><dt>Sell</dt><dd>0.0520</dd></div></dl></article>
    <article><h3>GBP</h3><dl><div><dt>Buy</dt><dd>3.2300</dd></div><div><dt>Sell</dt><dd>3.4340</dd></div></dl></article>
    <article><h3>NOK</h3><dl><div><dt>Buy</dt><dd>0.2460</dd></div><div><dt>Sell</dt><dd>0.2700</dd></div></dl></article>
    <select><option>USD</option><option>EUR</option></select></section>`;
  const r = p.parseIsBankHtml(html);
  assert.deepStrictEqual([r.usdBuy, r.usdSell, r.eurBuy, r.eurSell], [2.579, 2.639, 2.735, 2.837]);
  assert.deepStrictEqual([r.gbpBuy, r.gbpSell, r.tryBuy, r.trySell], [3.23, 3.434, 0.05, 0.052]);
  assert.strictEqual(r.rubBuy, null);
  assert.strictEqual(p.coreRatesProblem(r), null);
});

test('Is Bank: page without rates is rejected', () => {
  assert.notStrictEqual(p.coreRatesProblem(p.parseIsBankHtml('<html><body>Maintenance</body></html>')), null);
});

const alphaHtml = (usdBuy, usdSell, eurBuy, eurSell) => `<div class="rates">
  <div><span>ვალუტა</span><span>ყიდვა</span><span>გაყიდვა</span></div>
  <div><span>🇺🇸</span><span>USD</span><span>${usdBuy}</span><span>₾</span><span>${usdSell}</span><span>₾</span></div>
  <div><span>🇪🇺</span><span>EUR</span><span>${eurBuy}</span><span>&#8382;</span><span>${eurSell}</span><span>₾</span></div>
</div>`;

test('Alpha Express: reads buy and sell from the new table', () => {
  const r = p.parseAlphaExpressHtml(alphaHtml('2.5800', '2.6000', '2.8200', '2.8600'));
  assert.deepStrictEqual([r.usdBuy, r.usdSell, r.eurBuy, r.eurSell], [2.58, 2.6, 2.82, 2.86]);
  assert.strictEqual(p.coreRatesProblem(r), null);
});

test('Alpha Express: same buy and sell (as on 17 Dec) is not saved', () => {
  const r = p.parseAlphaExpressHtml(alphaHtml('2.5919', '2.5919', '2.8368', '2.8368'));
  assert.strictEqual(r.usdBuy, 2.5919);
  assert.match(p.coreRatesProblem(r), /ერთნაირია/);
});

test('optional currencies with bad values are dropped, USD/EUR kept', () => {
  const r = p.cleanOptionalRates({ usdBuy: 2.58, usdSell: 2.59, eurBuy: 2.76, eurSell: 2.77,
    gbpBuy: null, gbpSell: null, rubBuy: 2.95, rubSell: 3.0, tryBuy: 0.049, trySell: 0.052 });
  assert.strictEqual(r.rubBuy, null);
  assert.strictEqual(r.tryBuy, 0.049);
  assert.strictEqual(r.usdBuy, 2.58);
});
