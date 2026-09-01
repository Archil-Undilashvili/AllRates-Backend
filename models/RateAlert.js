const mongoose = require('mongoose');

const rateAlertSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  alertType: {
    type: String,
    enum: ['official', 'market', 'company', 'forex', 'crypto', 'fuel', 'asset'],
    default: 'company',
    index: true
  },
  watchItemId: { type: String, default: '', index: true },
  displayName: { type: String, default: '' },
  companyKey: { type: String, default: '' },
  companyName: { type: String, default: '' },
  pair: {
    type: String,
    required: true
  },
  side: {
    type: String,
    required: true,
    enum: ['buy', 'sell', 'rate'],
    default: 'sell'
  },
  operator: {
    type: String,
    required: true,
    enum: ['lt', 'gt', 'pct']
  },
  targetRate: { type: Number, required: true },
  targetPercent: Number,
  baselineRate: Number,
  status: {
    type: String,
    enum: ['active', 'triggered'],
    default: 'active',
    index: true
  },
  triggeredAt: Date,
  triggeredRate: Number,
  sentTo: String
}, { timestamps: true });

module.exports = mongoose.model('RateAlert', rateAlertSchema);
