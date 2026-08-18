const mongoose = require("mongoose");

// ── PlatformSettings ───────────────────────────────────────────────────────
// Singleton document. Only one record ever exists (key: "global").
// All platform-wide configuration lives here.
const PlatformSettingsSchema = new mongoose.Schema(
  {
    // Singleton key — ensures only one document exists
    key: {
      type: String,
      default: "global",
      unique: true,
      immutable: true,
    },

    // ── Commission ────────────────────────────────────────────────────────
    commissionRate: {
      type: Number,
      required: true,
      default: 10, // 10% — matches the previous hard-coded COMMISSION_RATE (0.10 * 100)
      min: [0, "Commission rate cannot be negative"],
      max: [100, "Commission rate cannot exceed 100%"],
    },

    // ── Audit trail for commission changes ────────────────────────────────
    commissionHistory: [
      {
        previousRate:  { type: Number, required: true },
        newRate:       { type: Number, required: true },
        changedBy:     { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
        changedByName: { type: String, default: "" },
        changedAt:     { type: Date, default: Date.now },
        note:          { type: String, default: "" },
      },
    ],
  },
  {
    timestamps: true,
  }
);

// ── Static helper: get (or seed) the singleton ────────────────────────────
PlatformSettingsSchema.statics.getSettings = async function () {
  let settings = await this.findOne({ key: "global" });
  if (!settings) {
    settings = await this.create({ key: "global" });
  }
  return settings;
};

module.exports = mongoose.model("PlatformSettings", PlatformSettingsSchema);
