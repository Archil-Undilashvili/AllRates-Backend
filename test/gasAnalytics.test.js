const test = require('node:test');
const assert = require('node:assert');
const { buildGasAnalytics, buildGasMarketSummaryFromCompanyPairs, pickGasCompanyPairs } = require('../routes/gas');

const rec = (company, createdAt, prices) => ({ company, createdAt, prices });

test('builds market averages and per-product daily series', () => {
  const records = [
    rec('Gulf', '2026-12-01T00:15:00Z', [{ product: 'G-Force სუპერი', price: 4.5 }, { product: 'ევრო დიზელი', price: 4.7 }]),
    rec('Wissol', '2026-12-01T00:15:00Z', [{ product: 'ეკო სუპერი', standardPrice: 4.6, selfServicePrice: 4.4 }]),
    rec('Gulf', '2026-12-02T00:15:00Z', [{ product: 'G-Force  სუპერი', price: 4.6 }]),
    // იმავე დღის უფრო გვიანდელი ჩანაწერი ცვლის ადრეულს
    rec('Gulf', '2026-12-02T10:00:00Z', [{ product: 'G-Force სუპერი', price: 4.65 }]),
    rec('Lukoil', '2026-12-02T00:15:00Z', [{ product: 'Super Ecto 100', price: 0 }])
  ];
  const out = buildGasAnalytics(records);
  const superAvg = out.series.find(s => s.key === 'MARKET-SUPER');
  // საშუალო მხოლოდ სტანდარტული ფასით: (4.5 + 4.6)/2; მეორე დღეს Wissol-ს არ აქვს ჩანაწერი → მისი ბოლო ფასი (4.6) გადმოდის
  assert.deepStrictEqual(superAvg.points.map(p => p.price), [4.55, 4.625]);
  const gulfSuper = out.series.filter(s => s.company === 'Gulf' && s.label === 'G-Force სუპერი');
  assert.strictEqual(gulfSuper.length, 1);
  assert.deepStrictEqual(gulfSuper[0].points.map(p => p.price), [4.5, 4.65]);
  assert.match(gulfSuper[0].key, /^GULF-[0-9A-Z]+$/);
  assert.ok(!out.series.some(s => s.label === 'Super Ecto 100'), 'zero prices are skipped');
  assert.strictEqual(out.series.find(s => s.company === 'Wissol').points[0].price, 4.6, 'company series uses the standard price');
});

test('tbilisi day boundary groups late-UTC records into next day', () => {
  const out = buildGasAnalytics([rec('Gulf', '2026-12-01T21:00:00Z', [{ product: 'სუპერი', price: 4 }])]);
  assert.strictEqual(out.series[0].points[0].timestamp, '2026-12-02T00:00:00.000Z');
});

test('market average drops a company whose last record is older than 7 days', () => {
  const out = buildGasAnalytics([
    rec('Gulf', '2026-12-01T00:15:00Z', [{ product: 'სუპერი', price: 4 }]),
    rec('Wissol', '2026-12-01T00:15:00Z', [{ product: 'სუპერი', standardPrice: 5 }]),
    rec('Gulf', '2026-12-10T00:15:00Z', [{ product: 'სუპერი', price: 4.2 }])
  ]);
  assert.deepStrictEqual(out.series.find(s => s.key === 'MARKET-SUPER').points.map(p => p.price), [4.5, 4.2]);
});

test('fallback (fake) prices and CNG are kept out of averages', () => {
  const out = buildGasAnalytics([
    rec('Rompetrol', '2026-12-01T00:15:00Z', [{ product: 'სუპერი', price: 9, details: { fallback: true } }]),
    rec('Gulf', '2026-12-01T00:15:00Z', [{ product: 'სუპერი', price: 4 }]),
    rec('Wissol', '2026-12-01T00:15:00Z', [{ product: 'ვისოლ გაზი', code: 'CNG', productEng: 'CNG', standardPrice: 1.64 }]),
    rec('Socar', '2026-12-01T00:15:00Z', [{ product: 'თხევადი აირი', code: 'LPG', price: 2.09 }])
  ]);
  assert.deepStrictEqual(out.series.find(s => s.key === 'MARKET-SUPER').points.map(p => p.price), [4]);
  assert.deepStrictEqual(out.series.find(s => s.key === 'MARKET-LPG').points.map(p => p.price), [2.09]);
});

test('market summary: standard and self-service averages, previous = prior day, stale companies skipped', () => {
  const now = Date.parse('2026-12-21T12:00:00Z');
  const pairs = pickGasCompanyPairs([
    { company: 'Wissol', records: [
      rec('Wissol', '2026-12-21T11:00:00Z', [{ product: 'სუპერი', standardPrice: 4.5, selfServicePrice: 4.3 }]),
      rec('Wissol', '2026-12-21T10:00:00Z', [{ product: 'სუპერი', standardPrice: 4.5, selfServicePrice: 4.3 }]),
      rec('Wissol', '2026-12-20T00:15:00Z', [{ product: 'სუპერი', standardPrice: 4.4, selfServicePrice: 4.2 }])
    ] },
    { company: 'Socar', records: [rec('Socar', '2026-12-21T00:15:00Z', [{ product: 'სუპერი', price: 4.7, cardPrice: 4.5 }])] },
    { company: 'Old', records: [rec('Old', '2026-12-01T00:15:00Z', [{ product: 'სუპერი', price: 9 }])] }
  ], now);
  const summary = buildGasMarketSummaryFromCompanyPairs(pairs);
  const superCat = summary.categories.find(c => c.key === 'super');
  assert.strictEqual(superCat.average, 4.6); // (4.5 + 4.7)/2 — Old გამოტოვებულია, ბარათის ფასი არ ითვლება
  assert.strictEqual(superCat.count, 2);
  assert.strictEqual(superCat.previousAverage, 4.4); // წინა დღე და არა იმავე დღის 10:00 ჩანაწერი
  assert.strictEqual(superCat.selfService.average, 4.3); // მხოლოდ Wissol-ს აქვს თვითმომსახურება
  assert.strictEqual(superCat.selfService.count, 1);
});
