/**
 * Notification Service
 *
 * Core reusable service for creating and dispatching notifications.
 * To add a new notification type in the future, add a new builder function
 * (e.g. buildOrderCancelledNotification) and call createAndEmit() with it —
 * the core pipeline stays unchanged.
 */

const Notification = require("../models/Notification");

// Populated at server startup via initNotificationService()
let _io = null;

/**
 * Call once from server.js after Socket.IO is set up.
 * @param {import("socket.io").Server} io
 */
function initNotificationService(io) {
  _io = io;
}

// ── Core pipeline ──────────────────────────────────────────────────────────

/**
 * Persist a notification to MongoDB, then emit it over Socket.IO to the
 * vendor's private room if they are online.
 *
 * @param {Object} params
 * @param {string} params.recipientId       - The vendor / admin / customer id
 * @param {string} [params.recipientRole]   - "vendor" | "admin" | "customer"
 * @param {string} params.type              - Notification type constant
 * @param {string} params.title
 * @param {string} params.message
 * @param {string} [params.relatedEntityType]
 * @param {string} [params.relatedEntityId]
 * @returns {Promise<import("mongoose").Document>} saved notification
 */
async function createAndEmit({
  recipientId,
  recipientRole = "vendor",
  type,
  title,
  message,
  relatedEntityType = "order",
  relatedEntityId,
}) {
  // 1. Persist
  const notification = await Notification.create({
    recipientId,
    recipientRole,
    type,
    title,
    message,
    relatedEntityType,
    relatedEntityId,
    isRead: false,
  });

  // 2. Emit in real-time if Socket.IO is available
  if (_io) {
    const room = `vendor_${recipientId.toString()}`;
    _io.to(room).emit("newOrderNotification", {
      notificationId: notification._id.toString(),
      title:          notification.title,
      message:        notification.message,
      orderId:        relatedEntityId ? relatedEntityId.toString() : null,
      createdAt:      notification.createdAt,
    });
  }

  return notification;
}

// ── Notification type builders ──────────────────────────────────────────────
// Each builder constructs the payload for a specific event type.
// Add future types here without touching createAndEmit().

/**
 * Fire a NEW_ORDER notification for a vendor.
 * @param {Object} p
 * @param {string} p.vendorId
 * @param {string} p.orderId
 * @param {string} p.orderNumber   - short display id (last 6 chars of orderId)
 * @param {number} p.amount
 * @param {string} p.customerName
 */
async function notifyNewOrder({ vendorId, orderId, orderNumber, amount, customerName }) {
  return createAndEmit({
    recipientId:       vendorId,
    recipientRole:     "vendor",
    type:              "NEW_ORDER",
    title:             "New Order Received",
    message:           `Order #${orderNumber} • ${amount.toLocaleString()} ETB from ${customerName}`,
    relatedEntityType: "order",
    relatedEntityId:   orderId,
  });
}

// Future stubs (not implemented yet — add body when needed):
// async function notifyOrderCancelled({ vendorId, orderId, ... }) { ... }
// async function notifyRefundRequest({ vendorId, orderId, ... }) { ... }
// async function notifyReturnRequest({ vendorId, orderId, ... }) { ... }
// async function notifyProductApproved({ vendorId, productId, ... }) { ... }

module.exports = {
  initNotificationService,
  createAndEmit,
  notifyNewOrder,
};
