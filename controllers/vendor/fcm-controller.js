/**
 * Vendor FCM Controller
 *
 * Handles device/browser FCM token registration and deregistration for vendors.
 *
 * Security rules enforced here:
 *  - userId is ALWAYS taken from req.user.id (the verified JWT) — never from
 *    the request body. A client cannot register a token for another vendor.
 *  - Only users with role === "vendor" can register tokens.
 *  - Token length is validated to reject obviously bad inputs before hitting
 *    the database.
 */

const FCMDevice = require("../../models/FCMDevice");

// ── POST /api/vendor/fcm-token ─────────────────────────────────────────────
// Register (or refresh) an FCM token for the authenticated vendor.
// Uses upsert on (userId, token) so refreshing the same browser is idempotent.
const registerToken = async (req, res) => {
  try {
    const userId = req.user?.id;
    const role   = req.user?.role;

    // Auth guard — must be an authenticated vendor
    if (!userId) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }
    if (role !== "vendor") {
      return res.status(403).json({
        success: false,
        message: "Only vendors can register FCM tokens",
      });
    }

    const { token, platform = "web", browser = "" } = req.body;

    // Basic validation — FCM tokens are typically 140–200 chars
    if (!token || typeof token !== "string" || token.length < 20 || token.length > 500) {
      return res.status(400).json({
        success: false,
        message: "A valid FCM registration token is required",
      });
    }

    // Upsert: create new row or refresh an existing one for this (vendor, token) pair.
    // Setting isActive: true re-activates a token we may have previously deactivated
    // (e.g. the user cleared browser data and FCM issued the same token again — rare
    // but handled safely).
    const device = await FCMDevice.findOneAndUpdate(
      { userId, token },                       // filter
      {
        $set: {
          platform,
          browser,
          isActive:   true,
          lastSeenAt: new Date(),
        },
        $setOnInsert: { userId, token },       // only on new document
      },
      {
        upsert:    true,
        new:       true,
        setDefaultsOnInsert: true,
      }
    );

    return res.status(200).json({
      success: true,
      message: "FCM token registered",
      data:    { deviceId: device._id },
    });
  } catch (err) {
    // Duplicate key on a race-condition upsert — harmless, treat as success
    if (err.code === 11000) {
      return res.status(200).json({ success: true, message: "FCM token already registered" });
    }
    console.error("registerToken error:", err);
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── DELETE /api/vendor/fcm-token ──────────────────────────────────────────
// Deregister an FCM token (vendor logged out / disabled notifications).
// Soft-deactivates rather than deleting so audit history is preserved.
const deregisterToken = async (req, res) => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const { token } = req.body;

    if (!token || typeof token !== "string") {
      return res.status(400).json({ success: false, message: "token is required" });
    }

    // Only deactivate the token that belongs to this vendor — prevents a vendor
    // from deactivating another vendor's token by guessing it
    const result = await FCMDevice.findOneAndUpdate(
      { userId, token },
      { $set: { isActive: false } },
      { new: true }
    );

    if (!result) {
      // Token not found for this vendor — idempotent, not an error
      return res.status(200).json({ success: true, message: "Token not found (already removed)" });
    }

    return res.status(200).json({ success: true, message: "FCM token deregistered" });
  } catch (err) {
    console.error("deregisterToken error:", err);
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── GET /api/vendor/fcm-token/status ─────────────────────────────────────
// Returns whether the authenticated vendor has at least one active FCM token.
// Used by the frontend "Enable Notifications" UI to reflect current state on
// page load without re-requesting permission from the browser.
const getTokenStatus = async (req, res) => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const count = await FCMDevice.countDocuments({ userId, isActive: true });

    return res.status(200).json({
      success: true,
      data: { hasActiveToken: count > 0, activeDeviceCount: count },
    });
  } catch (err) {
    console.error("getTokenStatus error:", err);
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

module.exports = { registerToken, deregisterToken, getTokenStatus };
