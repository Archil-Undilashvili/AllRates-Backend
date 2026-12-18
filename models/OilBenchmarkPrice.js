const mongoose = require('mongoose');

// Brent / WTI ნავთობის დღიური ფასები (USD ბარელზე).
// kind: 'spot'    — EIA-ს ფიზიკური spot ფასი (Europe Brent, WTI Cushing), ქვეყნდება რამდენიმე დღის დაგვიანებით
//       'futures' — ბირჟის უახლოესი თვის ფიუჩერსის დღიური საშუალო (ICE Brent, NYMEX WTI), OilPriceAPI-დან
const oilBenchmarkPriceSchema = new mongoose.Schema({
  benchmark: { type: String, enum: ['BRENT', 'WTI'], required: true },
  kind: { type: String, enum: ['spot', 'futures'], required: true },
  date: { type: String, required: true }, // YYYY-MM-DD
  price: { type: Number, required: true },
  currency: { type: String, default: 'USD' },
  unit: { type: String, default: 'barrel' },
  source: { type: String, required: true },
  sourceCode: String
}, { timestamps: true });

oilBenchmarkPriceSchema.index({ benchmark: 1, kind: 1, date: 1 }, { unique: true });

module.exports = mongoose.model('OilBenchmarkPrice', oilBenchmarkPriceSchema);
