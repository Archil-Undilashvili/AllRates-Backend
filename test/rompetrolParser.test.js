const test = require('node:test');
const assert = require('node:assert');
const { parseRompetrolFuelPrices } = require('../scrapers/gas/rompetrol');

const row = (a, b) => `<tr> <td> ${a} </td> <td> ${b} </td> </tr>`;
const html = `<a id="pricelist"></a><section><table><thead><tr><th>პროდუქტი</th><th>ლარი / ლ</th></tr></thead><tbody>
${row('efix სუპერი', '4.52')}${row('- efix სუპერი (თვითმომსახურების სადგურებზე)', '4.42')}
${row('efix ევრო რეგულარი', '3.91')}${row('- ევრო რეგულარი (თვითმომსახურების სადგურებზე)', '3.81')}
${row('ევრო დიზელი', '4.89')}${row('- ევრო დიზელი (თვითმომსახურების სადგურებზე)', '4.79')}
</tbody></table></section>`;

test('Rompetrol self-service rows attach to the product above', () => {
  assert.deepStrictEqual(parseRompetrolFuelPrices(html).map((p) => [p.product, p.price, p.selfServicePrice]), [
    ['efix სუპერი', 4.52, 4.42],
    ['efix ევრო რეგულარი', 3.91, 3.81],
    ['ევრო დიზელი', 4.89, 4.79]
  ]);
});
