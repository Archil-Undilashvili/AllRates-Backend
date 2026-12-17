const axios = require('axios');
const Rate = require('../models/Rate');
const { parseGiroApi, coreRatesProblem, cleanOptionalRates } = require('./lib/rateParsers');

// girocredit.ge now redirects to giro.ge, whose page loads rates from this JSON.
const GIRO_API_URL = 'https://giro.ge/api/currency';

async function fetchGiroRates() {
  try {
    const { data } = await axios.get(GIRO_API_URL, {
      timeout: 20000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; AllRates.ge scraper)',
        'Accept': 'application/json'
      }
    });

    const json = typeof data === 'string' ? JSON.parse(data) : data;
    const rates = parseGiroApi(json);

    // Never save an empty or broken row as success.
    const problem = coreRatesProblem(rates);
    if (problem) {
      throw new Error(`Giro-ს პასუხი არავალიდურია, ბაზაში არაფერი ჩაიწერა: ${problem}`);
    }

    const clean = cleanOptionalRates(rates);
    const newRate = new Rate({ company: 'Giro', ...clean, date: new Date() });

    await newRate.save();
    console.log(`✅ [Giro] მონაცემები წარმატებით შეინახა ბაზაში! USD: ${newRate.usdBuy}/${newRate.usdSell}, EUR: ${newRate.eurBuy}/${newRate.eurSell}`);
  } catch (error) {
    console.error('❌ [Giro] სკრეპინგის შეცდომა:', error.message);
  }
}

module.exports = fetchGiroRates;
