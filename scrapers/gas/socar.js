const axios = require('axios');
const GasPrice = require('../../models/GasPrice');
const { DEFAULT_HEADERS, toNumber, logSaved, logError } = require('./utils');

const SOCAR_URL = 'https://sgp.ge/sgp-backend/api/integration/info/current-prices';
// sgp.ge მთავარ გვერდზე „ენერჯი ბარათის“ ფასებს ამ endpoint-იდან და ამ საჯარო ბარათის ნომრით იღებს.
const SOCAR_CARD_URL = 'https://sgp.ge/sgp-backend/api/integration/info/current-discounted-prices?cardNumber=0007001991';
const SOCAR_CARD_NAME = 'ენერჯი ბარათი';

function parseSocarFuelPrices(data) {
  const currentPrices = data && data.GetCurrentPrices;
  if (!currentPrices || currentPrices.Status !== '1') {
    const message = currentPrices && currentPrices.Message ? currentPrices.Message : 'Unknown API response';
    throw new Error(`Socar prices API did not return success: ${message}`);
  }

  if (!Array.isArray(currentPrices.Results) || !currentPrices.Results.length) {
    throw new Error('Socar price rows were not found.');
  }

  return currentPrices.Results.map((item) => ({
    product: item.FuelNameGeo,
    productEng: item.FuelNameEng ? item.FuelNameEng.trim() : null,
    code: item.FuelCode,
    price: toNumber(item.FuelUnitPrice),
    currency: 'GEL',
    actionDate: item.ActionDate
  })).filter((item) => item.product && Number.isFinite(item.price) && item.price > 0);
}

// ენერჯი ბარათის ფასებს ვამატებთ შესაბამის პროდუქტს (FuelCode-ით) ველში cardPrice.
function applySocarCardPrices(prices, data) {
  const cardPrices = data && data.GetCurrentPricesByCardNumber;
  if (!cardPrices || cardPrices.Status !== '1' || !Array.isArray(cardPrices.Results)) return prices;

  const byCode = new Map(cardPrices.Results.map((item) => [item.FuelCode, item]));
  return prices.map((price) => {
    const card = byCode.get(price.code);
    const cardPrice = card ? toNumber(card.DiscountPrice) : null;
    if (!Number.isFinite(cardPrice) || cardPrice <= 0 || cardPrice >= price.price) return price;
    return {
      ...price,
      cardPrice,
      details: { ...(price.details || {}), cardName: SOCAR_CARD_NAME, cardDiscount: toNumber(card.Discount) }
    };
  });
}

async function fetchSocarGasPrices() {
  try {
    const { data } = await axios.get(SOCAR_URL, {
      timeout: 30000,
      headers: { ...DEFAULT_HEADERS, accept: 'application/json' }
    });

    let prices = parseSocarFuelPrices(data);
    try {
      const { data: cardData } = await axios.get(SOCAR_CARD_URL, {
        timeout: 30000,
        headers: { ...DEFAULT_HEADERS, accept: 'application/json' }
      });
      prices = applySocarCardPrices(prices, cardData);
    } catch (cardError) {
      console.warn(`⚠️ [Gas/Socar] ენერჯი ბარათის ფასები ვერ წამოვიდა: ${cardError.message}`);
    }
    const doc = new GasPrice({
      company: 'Socar',
      source: SOCAR_URL,
      prices
    });

    await doc.save();
    logSaved('Socar', doc.prices.length);
    return doc;
  } catch (error) {
    logError('Socar', error);
    throw error;
  }
}

module.exports = fetchSocarGasPrices;
module.exports.parseSocarFuelPrices = parseSocarFuelPrices;
module.exports.applySocarCardPrices = applySocarCardPrices;
