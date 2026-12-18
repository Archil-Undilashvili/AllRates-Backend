const test = require('node:test');
const assert = require('node:assert');
const { parseEiaCsv, parseOilPriceApiDaily } = require('../services/oilBenchmarks');

test('EIA CSV keeps rows from the start date and drops bad lines', () => {
  const rows = parseEiaCsv('Date,Price\n2020-12-31,51.2\n2021-01-04,50.37\n2021-01-05,\nbad,1\n2026-12-15,83.33\n', '2021-01-01');
  assert.deepStrictEqual(rows, [{ date: '2021-01-04', price: 50.37 }, { date: '2026-12-15', price: 83.33 }]);
});

test('OilPriceAPI daily payload becomes sorted date/price rows', () => {
  const rows = parseOilPriceApiDaily({ data: { prices: [
    { price: 88.33, as_of: '2026-12-17T00:00:00.000Z' },
    { price: 85.72, as_of: '2026-12-11T00:00:00.000Z' },
    { price: 0, as_of: '2026-12-12T00:00:00.000Z' }
  ] } });
  assert.deepStrictEqual(rows, [{ date: '2026-12-11', price: 85.72 }, { date: '2026-12-17', price: 88.33 }]);
});
