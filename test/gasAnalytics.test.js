const test = require('node:test');
const assert = require('node:assert');
const { buildGasAnalytics } = require('../routes/gas');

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
  assert.deepStrictEqual(superAvg.points.map(p => p.price), [4.45, 4.65]); // (4.5 + min(4.6,4.4))/2, then Gulf only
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
