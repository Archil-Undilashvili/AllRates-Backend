const test = require('node:test');
const assert = require('node:assert');
const { parseSocarFuelPrices, applySocarCardPrices } = require('../scrapers/gas/socar');
const { parseLukoilFuelPrices } = require('../scrapers/gas/lukoil');

test('Socar: standard prices plus Energy card prices by FuelCode', () => {
  const prices = parseSocarFuelPrices({ GetCurrentPrices: { Status: '1', Results: [
    { FuelNameGeo: 'ნანო სუპერი', FuelNameEng: 'Nano Super ', FuelCode: 'SUPER', FuelUnitPrice: 4.5 },
    { FuelNameGeo: 'თხევადი აირი', FuelNameEng: 'LPG', FuelCode: 'LPG', FuelUnitPrice: 2.09 }
  ] } });
  const merged = applySocarCardPrices(prices, { GetCurrentPricesByCardNumber: { Status: '1', Results: [
    { FuelCode: 'SUPER', Discount: 0.15, DiscountPrice: 4.35 },
    { FuelCode: 'LPG', Discount: 0, DiscountPrice: 2.09 }
  ] } });
  assert.strictEqual(merged[0].price, 4.5);
  assert.strictEqual(merged[0].cardPrice, 4.35);
  assert.strictEqual(merged[0].details.cardName, 'ენერჯი ბარათი');
  assert.strictEqual(merged[1].cardPrice, undefined);
});

test('Socar: card endpoint failure leaves standard prices intact', () => {
  const prices = [{ product: 'x', code: 'SUPER', price: 4.5 }];
  assert.deepStrictEqual(applySocarCardPrices(prices, null), prices);
});

test('Lukoil: skips products listed at 0.00', () => {
  const card = (v, n) => `<span class="bg-white border-[1px] border-lk-main"><div><img></div><div><p>${v}</p><p>${n}</p></div></span>`;
  const html = `<div class="lg:grid lg:grid-cols-5">${card('0.00', 'Super Ecto 100')}${card('4.48', 'Super Ecto')}${card('4.80', 'Euro Diesel')}</div>
<div class="x"><a href="/prices-history"><p>ფასების ისტორია</p></a></div>`;
  assert.deepStrictEqual(parseLukoilFuelPrices(html).map((p) => [p.product, p.price]), [['Super Ecto', 4.48], ['Euro Diesel', 4.8]]);
});
