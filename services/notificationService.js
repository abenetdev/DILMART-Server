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
 *   3. FCM — push to vendor devices (NEW_ORDER + recipientRole=vendor ONLY)
 */

const Notification = require("../models/Notification");
const { sendNewOrderNotification } = require("./fcmService");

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
 * Persist a notification to MongoDB, emit it over Socket.IO, and — for
 * vendor NEW_ORDER notifications only — fire an FCM push.
 *
 * @param {Object} params
 * @param {string} params.recipientId        - The vendor / admin / customer id
 * @param {string} [params.recipientRole]    - "vendor" | "admin" | "customer"
 * @param {string} params.type               - Notification type constant
 * @param {string} params.title
 * @param {string} params.message
 * @param {string} [params.relatedEntityType]
 * @param {string} [params.relatedEntityId]
 * @param {string} [params.vendorOrderId]    - Human-readable vendor order ref
 *                                             (ORD-XXXXX). Forwarded to FCM
 *                                             payload for deep-linking only.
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
  vendorOrderId,          // NEW — passed through from notifyNewOrder()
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

  // ── 2. Socket.IO — real-time in-app (existing behaviour, unchanged) ───────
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

  // ── 3. FCM push — vendor NEW_ORDER notifications only ────────────────────
  // Gate: only vendor role + NEW_ORDER type to avoid pushing admin/customer
  // notifications or any future notification types that should not get FCM.
  // Fire-and-forget: errors are swallowed inside sendNewOrderNotification()
  // so they can NEVER affect the return value or break the caller.
  if (recipientRole === "vendor" && type === "NEW_ORDER") {
    sendNewOrderNotification({
      vendorId:      recipientId.toString(),
      orderId:       relatedEntityId ? relatedEntityId.toString() : null,
      vendorOrderId: vendorOrderId || null,
    }).catch((err) => {
      // Extra safety net — sendNewOrderNotification already catches internally
      console.error("[FCM] Unexpected error in sendNewOrderNotification:", err.message);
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
 * @param {string} p.orderNumber   - vendorOrderId (ORD-XXXXX) — matches dashboard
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
    vendorOrderId:     orderNumber,   // forwarded to FCM for the deep-link payload
  });
}

// ── Return & Refund notifications ─────────────────────────────────────────
// None of these are vendor+NEW_ORDER so they will NOT trigger FCM.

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
