const test = require('node:test');
const assert = require('node:assert');
const { parseGulfFuelPrices } = require('../scrapers/gas/gulf');

const th = (cls, name, small = '') => `<td class="${cls}"><div class="th-inner"><a href="#"><span class="normal">${name}</span><span class="small">${small}</span></a></div></td>`;
const td = (cls, v) => `<td class="${cls}"><span>${v}</span></td>`;
const html = `<table><tr class="prices_header">${th('first', 'თარიღი')}${th('g_col', 'G-Force სუპერი', 'GS')}${th('g_col', 'ევრო დიზელი', 'ED')}
<!--<td class="g_col">old</td>-->${th('gp_col', 'G-Force სუპერი')}${th('gp_col', 'ევრო დიზელი')}</tr>
<tr class="prices_cnt"><td><span>2026-12-02</span></td>${td('g_col', '4.49')}${td('g_col', '4.69')}${td('gp_col', '4.39')}${td('gp_col last', '4.59')}</tr></table>`;

test('Gulf parser keeps Gulf and Gulf+ columns apart', () => {
  const { latestDate, prices } = parseGulfFuelPrices(html);
  assert.strictEqual(latestDate, '2026-12-02');
  assert.deepStrictEqual(prices.map((p) => [p.product, p.price, p.details.network]), [
    ['G-Force სუპერი', 4.49, 'Gulf'],
    ['ევრო დიზელი', 4.69, 'Gulf'],
    ['G-Force სუპერი (Gulf+)', 4.39, 'Gulf+'],
    ['ევრო დიზელი (Gulf+)', 4.59, 'Gulf+']
  ]);
});
