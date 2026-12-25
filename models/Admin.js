const mongoose = require('mongoose');

// ერთჯერადი 6-ნიშნა კოდი ადმინ პანელის გასახსნელად (კოდი მხოლოდ HMAC-ით ინახება).
const adminCodeSchema = new mongoose.Schema({
  _id: String,
  userId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  expiresAt: { type: Date, required: true }
});
adminCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// გახსნილი ადმინ სესია: კონკრეტულ JWT ტოკენზეა მიბმული (ტოკენის sha256 ჰეში).
const adminUnlockSchema = new mongoose.Schema({
  _id: String,
  userId: { type: mongoose.Schema.Types.ObjectId, required: true },
  until: { type: Date, required: true }
});
adminUnlockSchema.index({ until: 1 }, { expireAfterSeconds: 0 });

const adminAuditSchema = new mongoose.Schema({
  at: { type: Date, default: Date.now, index: true },
  admin: String,
  action: String,
  target: String
});

module.exports = {
  AdminCode: mongoose.models.AdminCode || mongoose.model('AdminCode', adminCodeSchema),
  AdminUnlock: mongoose.models.AdminUnlock || mongoose.model('AdminUnlock', adminUnlockSchema),
  AdminAudit: mongoose.models.AdminAudit || mongoose.model('AdminAudit', adminAuditSchema)
};
