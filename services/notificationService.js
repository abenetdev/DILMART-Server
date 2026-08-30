/**
 * Notification Service
 *
 * Core reusable service for creating and dispatching notifications.
 * To add a new notification type in the future, add a new builder function
 * (e.g. buildOrderCancelledNotification) and call createAndEmit() with it —
 * the core pipeline stays unchanged.
 *
 * Delivery channels (per notification):
 *   1. MongoDB — always persisted (source of truth)
 *   2. Socket.IO — real-time in-app delivery when vendor is online
 *   3. SMS — out-of-app delivery via SMS Ethiopia (event-specific, non-blocking)
 */

const Notification = require("../models/Notification");
const User         = require("../models/User");
const { sendSMS }  = require("../helpers/smsService");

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
 * Persist a notification to MongoDB and emit it over Socket.IO.
 *
 * @param {Object} params
 * @param {string} params.recipientId        - The vendor / admin / customer id
 * @param {string} [params.recipientRole]    - "vendor" | "admin" | "customer"
 * @param {string} params.type               - Notification type constant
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
  // ── 1. Persist ────────────────────────────────────────────────────────────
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

  // ── 2. Socket.IO — real-time in-app ──────────────────────────────────────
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
 *
 * Channels:
 *   1. MongoDB + Socket.IO  — via createAndEmit() (always)
 *   2. SMS Ethiopia          — non-blocking; failure never affects channels 1 & 2
 *
 * Duplicate protection: confirmPaidOrders() already guards against re-running
 * for orders that are already paid (alreadyPaid fast-path), so this function
 * is called at most once per vendor order.
 *
 * @param {Object} p
 * @param {string} p.vendorId
 * @param {string} p.orderId
 * @param {string} p.orderNumber   - vendorOrderId (ORD-XXXXX) — matches dashboard
 * @param {number} p.amount
 * @param {string} p.customerName
 */
async function notifyNewOrder({ vendorId, orderId, orderNumber, amount, customerName }) {
  // ── 1 & 2. MongoDB + Socket.IO (existing pipeline — untouched) ────────────
  const notification = await createAndEmit({
    recipientId:       vendorId,
    recipientRole:     "vendor",
    type:              "NEW_ORDER",
    title:             "New Order Received",
    message:           `Order #${orderNumber} • ${amount.toLocaleString()} ETB from ${customerName}`,
    relatedEntityType: "order",
    relatedEntityId:   orderId,
  });

  // ── 3. SMS — non-blocking, fire-and-forget ────────────────────────────────
  // Fetch the vendor's phone from the User record.
  // This runs after in-app notification is already saved — SMS failure is safe.
  (async () => {
    try {
      const vendor = await User.findById(vendorId).select("phone").lean();
      if (!vendor?.phone) {
        console.warn(`[notificationService] Vendor ${vendorId} has no phone — SMS skipped for order ${orderNumber}.`);
        return;
      }

      const smsText = `DilMart: New order #${orderNumber} received. Open DilMart to view the order.`;

      await sendSMS({ msisdn: vendor.phone, text: smsText });
    } catch (err) {
      // SMS errors must never surface to the caller or affect order processing
      console.error(`[notificationService] SMS send failed for order ${orderNumber} (vendor ${vendorId}):`, err);
    }
  })();

  return notification;
}

// ── Return & Refund notifications ─────────────────────────────────────────

async function notifyReturnSubmitted({ vendorId, returnId, orderId, orderNumber, customerName }) {
  return createAndEmit({
    recipientId: vendorId, recipientRole: "vendor",
    type: "RETURN_REQUEST", title: "New Return Request",
    message: `${customerName} has requested a return for Order #${orderNumber}.`,
    relatedEntityType: "return", relatedEntityId: returnId,
  });
}

async function notifyReturnApproved({ customerId, returnId, orderId }) {
  return createAndEmit({
    recipientId: customerId, recipientRole: "customer",
    type: "RETURN_APPROVED", title: "Return Request Approved",
    message: "Your return request has been approved. Please ship the item back.",
    relatedEntityType: "return", relatedEntityId: returnId,
  });
}

async function notifyReturnRejected({ customerId, returnId, reason }) {
  return createAndEmit({
    recipientId: customerId, recipientRole: "customer",
    type: "RETURN_REJECTED", title: "Return Request Rejected",
    message: `Your return request was rejected. ${reason ? "Reason: " + reason : "You may escalate to DilMart support."}`,
    relatedEntityType: "return", relatedEntityId: returnId,
  });
}

async function notifyReturnEscalated({ adminId, returnId, orderId, orderNumber }) {
  return createAndEmit({
    recipientId: adminId, recipientRole: "admin",
    type: "RETURN_ESCALATED", title: "Return Escalated to Admin",
    message: `Return for Order #${orderNumber} has been escalated and requires your review.`,
    relatedEntityType: "return", relatedEntityId: returnId,
  });
}

async function notifyRefundProcessed({ customerId, returnId, amount }) {
  return createAndEmit({
    recipientId: customerId, recipientRole: "customer",
    type: "REFUND_PROCESSED", title: "Refund Processed",
    message: `Your refund of ETB ${amount?.toLocaleString()} has been processed successfully.`,
    relatedEntityType: "return", relatedEntityId: returnId,
  });
}

async function notifyVendorReturnShipped({ vendorId, returnId, trackingNumber }) {
  return createAndEmit({
    recipientId: vendorId, recipientRole: "vendor",
    type: "RETURN_SHIPPED", title: "Customer Shipped Return",
    message: `A customer has shipped a return item.${trackingNumber ? " Tracking: " + trackingNumber : ""}`,
    relatedEntityType: "return", relatedEntityId: returnId,
  });
}

async function notifyVendorTimeout({ adminId, returnId, orderNumber }) {
  return createAndEmit({
    recipientId: adminId, recipientRole: "admin",
    type: "VENDOR_TIMEOUT", title: "Vendor Response Timeout",
    message: `Vendor did not respond to return request for Order #${orderNumber}. Auto-escalated.`,
    relatedEntityType: "return", relatedEntityId: returnId,
  });
}

module.exports = {
  initNotificationService,
  createAndEmit,
  notifyNewOrder,
  notifyReturnSubmitted,
  notifyReturnApproved,
  notifyReturnRejected,
  notifyReturnEscalated,
  notifyRefundProcessed,
  notifyVendorReturnShipped,
  notifyVendorTimeout,
};
