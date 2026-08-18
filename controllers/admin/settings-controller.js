const PlatformSettings = require("../../models/PlatformSettings");

// ── GET /api/admin/settings/commission ────────────────────────────────────
const getCommissionSettings = async (req, res) => {
  try {
    const settings = await PlatformSettings.getSettings();

    res.status(200).json({
      success: true,
      data: {
        commissionRate:    settings.commissionRate,
        commissionHistory: settings.commissionHistory || [],
        updatedAt:         settings.updatedAt,
      },
    });
  } catch (e) {
    console.error("getCommissionSettings:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── PUT /api/admin/settings/commission ────────────────────────────────────
const updateCommissionSettings = async (req, res) => {
  try {
    const adminId   = req.user.id;
    const adminName = req.user.userName || req.user.email || "Admin";
    const { commissionRate, note } = req.body;

    // ── Backend validation ────────────────────────────────────────────────
    if (commissionRate === undefined || commissionRate === null || commissionRate === "") {
      return res.status(400).json({
        success: false,
        message: "Commission rate is required",
      });
    }

    const parsed = parseFloat(commissionRate);

    if (isNaN(parsed)) {
      return res.status(400).json({
        success: false,
        message: "Commission rate must be a valid number",
      });
    }

    if (parsed < 0) {
      return res.status(400).json({
        success: false,
        message: "Commission rate cannot be negative",
      });
    }

    if (parsed > 100) {
      return res.status(400).json({
        success: false,
        message: "Commission rate cannot exceed 100%",
      });
    }

    // Round to 2 decimal places for consistency
    const newRate = parseFloat(parsed.toFixed(2));

    const settings = await PlatformSettings.getSettings();
    const previousRate = settings.commissionRate;

    // Only record history if the value actually changed
    if (newRate !== previousRate) {
      settings.commissionHistory.push({
        previousRate,
        newRate,
        changedBy:     adminId,
        changedByName: adminName,
        changedAt:     new Date(),
        note:          note?.trim() || "",
      });
    }

    settings.commissionRate = newRate;
    await settings.save();

    res.status(200).json({
      success: true,
      message: newRate === previousRate
        ? "Commission rate is already set to that value"
        : `Commission rate updated from ${previousRate}% to ${newRate}%`,
      data: {
        commissionRate:    settings.commissionRate,
        commissionHistory: settings.commissionHistory,
        updatedAt:         settings.updatedAt,
      },
    });
  } catch (e) {
    console.error("updateCommissionSettings:", e);

    // Mongoose validation errors
    if (e.name === "ValidationError") {
      const messages = Object.values(e.errors).map((err) => err.message);
      return res.status(400).json({
        success: false,
        message: messages.join(". "),
      });
    }

    res.status(500).json({ success: false, message: "Server error" });
  }
};

module.exports = {
  getCommissionSettings,
  updateCommissionSettings,
};
