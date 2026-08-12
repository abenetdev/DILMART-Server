/**
 * Return Eligibility Helper
 *
 * Determines whether an order/item is eligible for a return request.
 * All deadline logic is delegated to returnPolicy.js.
 */

const { calcReturnDeadline, RETURN_POLICY } = require("../config/returnPolicy");

/**
 * Check if a return request can be submitted for an order.
 *
 * @param {Object} order  — Mongoose order document (plain or lean)
 * @param {string} reason — Return reason key
 * @returns {{ eligible: boolean, reason: string, deadline?: Date }}
 */
function checkReturnEligibility(order, reason) {
  // 1. Order must be paid
  if (order.paymentStatus !== "paid") {
    return { eligible: false, reason: "Order has not been paid." };
  }

  // 2. Order must be delivered (or not delivered for not_delivered reason)
  if (reason === "not_delivered") {
    if (order.orderStatus === "delivered") {
      return { eligible: false, reason: "Order has already been delivered." };
    }
    if (!["shipped", "processing", "confirmed"].includes(order.orderStatus)) {
      return { eligible: false, reason: "Order is not in a deliverable state." };
    }
    return { eligible: true, reason: "ok" };
  }

  if (order.orderStatus !== "delivered") {
    return { eligible: false, reason: "Order must be delivered before requesting a return." };
  }

  // 3. Check return window
  // Use deliveredAt if available; fall back to orderUpdateDate for legacy orders
  const deliveredAt = order.deliveredAt || order.deliveryConfirmedAt || order.orderUpdateDate;
  if (!deliveredAt) {
    return { eligible: false, reason: "Delivery date could not be determined." };
  }

  const deadline = calcReturnDeadline(deliveredAt, reason);
  if (deadline && new Date() > deadline) {
    return {
      eligible: false,
      reason: `Return window for "${reason.replace(/_/g, " ")}" has expired (deadline: ${deadline.toLocaleDateString()}).`,
      deadline,
    };
  }

  // 4. Order must not already be refunded
  if (order.paymentStatus === "refunded") {
    return { eligible: false, reason: "This order has already been refunded." };
  }

  return { eligible: true, reason: "ok", deadline };
}

/**
 * Get return window details for all reasons on an order (for frontend display).
 */
function getEligibilityDetails(order) {
  const reasons = Object.keys(RETURN_POLICY.RETURN_WINDOWS);
  return reasons.map((r) => {
    const check = checkReturnEligibility(order, r);
    const deliveredAt = order.deliveredAt || order.deliveryConfirmedAt || order.orderUpdateDate;
    const deadline = calcReturnDeadline(deliveredAt, r);
    return {
      reason:    r,
      eligible:  check.eligible,
      message:   check.reason,
      deadline,
    };
  });
}

module.exports = { checkReturnEligibility, getEligibilityDetails };
