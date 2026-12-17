const axios = require('axios');
const Rate = require('../models/Rate');
const { parseIsBankHtml, coreRatesProblem, cleanOptionalRates } = require('./lib/rateParsers');

// The new isbank.ge (Dec 2026) dropped the old `.bank-values` markup and
// redirects /en/individual to /en/. Rates are in the "Exchange rates" block.
const ISBANK_URL = 'https://isbank.ge/en/';

async function fetchIsBankRates() {
  try {
    const { data: html } = await axios.get(ISBANK_URL, {
      timeout: 20000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      }
    });

    const rates = parseIsBankHtml(html);

    const problem = coreRatesProblem(rates);
    if (problem) {
      throw new Error(`Is Bank-ის გვერდზე კურსები ვერ წავიკითხეთ, ბაზაში არაფერი ჩაიწერა: ${problem}`);
    }

    const clean = cleanOptionalRates(rates);
    const newRate = new Rate({ company: 'IsBank', ...clean });

    await newRate.save();
    console.log(`✅ [Is Bank] მონაცემები წარმატებით შეინახა ბაზაში! USD: ${newRate.usdBuy}/${newRate.usdSell}, EUR: ${newRate.eurBuy}/${newRate.eurSell}`);
  } catch (error) {
    console.error('❌ [Is Bank] სკრეპინგის შეცდომა:', error.message);
  }
}

module.exports = fetchIsBankRates;
