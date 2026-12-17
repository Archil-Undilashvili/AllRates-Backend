const axios = require('axios');
const cheerio = require('cheerio');
const Rate = require('../models/Rate');
const { parseAlphaExpressHtml, coreRatesProblem } = require('./lib/rateParsers');

const ALPHA_EXPRESS_URL = 'https://alphaexpress.ge/';

function parseNumber(value) {
  const parsed = parseFloat(String(value || '').replace(',', '.').trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function parseAlphaExpressRates(html) {
  const $ = cheerio.load(html);
  const exchange = $('#exchange-rate');

  return {
    usdBuy: parseNumber(exchange.find('.buy-USD').first().text()),
    usdSell: parseNumber(exchange.find('.Sell-USD').first().text()),
    eurBuy: parseNumber(exchange.find('.buy-EUR').first().text()),
    eurSell: parseNumber(exchange.find('.Sell-EUR').first().text())
  };
}

async function fetchAlphaExpressRates() {
  try {
    const { data: html } = await axios.get(ALPHA_EXPRESS_URL, {
      timeout: 20000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; AllRates.ge scraper)',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      }
    });

    // Old markup (#exchange-rate .buy-USD ...) first, then the visible text of
    // the new page ("USD 2.5919 ₾ 2.5919 ₾").
    let rates = parseAlphaExpressRates(html);
    if (coreRatesProblem(rates)) {
      rates = parseAlphaExpressHtml(html);
    }

    // Skip empty rows and rows where buy equals sell (the page then shows one
    // reference number, not Alpha Express's own buy/sell quote).
    const problem = coreRatesProblem(rates);
    if (problem) {
      throw new Error(`Alpha Express-ის კურსები არავალიდურია, ბაზაში არაფერი ჩაიწერა: ${problem}`);
    }

    const newRate = new Rate({
      company: 'AlphaExpress',
      usdBuy: rates.usdBuy,
      usdSell: rates.usdSell,
      eurBuy: rates.eurBuy,
      eurSell: rates.eurSell,
      gbpBuy: null,
      gbpSell: null,
      rubBuy: null,
      rubSell: null,
      tryBuy: null,
      trySell: null,
      date: new Date()
    });

    await newRate.save();
    console.log(`✅ [AlphaExpress] მონაცემები წარმატებით შეინახა ბაზაში! USD: ${newRate.usdBuy}/${newRate.usdSell}, EUR: ${newRate.eurBuy}/${newRate.eurSell}`);
  } catch (error) {
    console.error('❌ [AlphaExpress] სკრეპინგის შეცდომა:', error.message);
  }
}

module.exports = fetchAlphaExpressRates;
module.exports.parseAlphaExpressRates = parseAlphaExpressRates;
