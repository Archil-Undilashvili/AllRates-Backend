const test = require('node:test');
const assert = require('node:assert');
const { parseWissolFuelPrices } = require('../scrapers/gas/wissol');

const html = `
<button class="prices_row"><span class="horizontal-text-wrapper"><img src="x.svg"><p>ეკო სუპერი</p></span>
  <p class="prices_price">4.49 ₾</p><p class="prices_price is-self-service">4.39 ₾</p></button>
<button aria-haspopup="dialog" class="prices_row"><span class="horizontal-text-wrapper"><img src="x.svg">
  <p>ვისოლ გაზი</p></span><p id="w" class="prices_price">
  1.64 ₾</p></button>
<div class="prices_row">
  <div class="horizontal-text-wrapper"><img src="x.svg"><p>
      ელ. ენერგია
  </p></div>
  <p class="prices_price">0.90 ₾</p>
</div>
<section><h2>ფასების დინამიკა</h2></section>`;

test('Wissol parser reads button rows and the div electricity row', () => {
  const rows = parseWissolFuelPrices(html);
  assert.deepStrictEqual(rows.map((r) => [r.product, r.standardPrice, r.selfServicePrice]), [
    ['ეკო სუპერი', 4.49, 4.39],
    ['ვისოლ გაზი', 1.64, null],
    ['ელ. ენერგია', 0.9, null]
  ]);
  assert.strictEqual(rows[2].type, 'ELECTRICITY');
  assert.deepStrictEqual(rows[2].details, { unit: 'kWh' });
});
