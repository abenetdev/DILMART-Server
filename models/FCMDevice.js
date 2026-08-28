/**
 * FCMDevice
 *
 * Stores Firebase Cloud Messaging registration tokens for vendor devices/
 * browser instances. One vendor can have many active registrations (phone,
 * laptop, tablet, multiple browsers).
 *
 * Design notes:
 *  - userId references User._id of the vendor. NOT trusted from the client —
 *    always set from req.user.id in the controller.
 *  - token is the FCM registration token returned by getToken() on the client.
 *  - The compound unique index on (userId, token) prevents duplicate entries
 *    for the same browser instance while allowing the same vendor on
 *    multiple devices.
 *  - isActive is set to false when FCM reports the token as unregistered/
 *    invalid, avoiding repeated sends to dead tokens.
 *  - lastSeenAt is updated on every successful register call so we can
 *    identify and prune long-stale tokens in the future.
 */

const mongoose = require("mongoose");

const FCMDeviceSchema = new mongoose.Schema(
  {
    // The vendor who owns this registration. Set server-side from the JWT —
    // never trusted from client input.
    userId: {
      type:     mongoose.Schema.Types.ObjectId,
      ref:      "User",
      required: true,
      index:    true,
    },

    // FCM registration token — uniquely identifies a browser/device instance.
    token: {
      type:     String,
      required: true,
    },

    // Browser/platform hints — purely informational for future debugging.
    platform: {
      type:    String,
      default: "web",
    },

    browser: {
      type:    String,
      default: "",
    },

    // Active flag — set to false when FCM reports the token as invalid.
    // We keep the record so we do not accidentally re-activate it on
    // a stale register call.
    isActive: {
      type:    Boolean,
      default: true,
      index:   true,
    },

    // Updated every time the same token re-registers (page refresh, etc.)
    lastSeenAt: {
      type:    Date,
      default: Date.now,
    },
  },
  {
    timestamps: true, // createdAt, updatedAt
  }
);

// One document per (vendor, token) pair — prevents duplicates.
FCMDeviceSchema.index({ userId: 1, token: 1 }, { unique: true });

// Fast lookup of all active tokens for a vendor when sending a push.
FCMDeviceSchema.index({ userId: 1, isActive: 1 });

module.exports = mongoose.model("FCMDevice", FCMDeviceSchema);
