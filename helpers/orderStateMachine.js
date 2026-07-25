/**
 * Order State Machine
 *
 * Central authority for all valid status transitions.
 * Every status change — regardless of where it originates — must pass through
 * validateTransition() before the order is mutated.
 *
 * To add future states (e.g. RETURN_REQUESTED, REFUND_ISSUED):
 *   1. Add them to ALLOWED_TRANSITIONS below.
 *   2. Add a new action endpoint in the controller.
 *   That's it — no other logic needs to change.
 */

// ── Transition table ───────────────────────────────────────────────────────

const ALLOWED_TRANSITIONS = {
  pending:    { next: ["confirmed"],   actor: "vendor"    },
  confirmed:  { next: ["processing"],  actor: "vendor"    },
  processing: { next: ["shipped"],     actor: "vendor"    },
  shipped:    { next: ["delivered"],   actor: "customer"  },
  delivered:  { next: [],              actor: null         },
  // "cancelled" exists only for failed-payment cleanup — not part of normal flow
  cancelled:  { next: [],              actor: null         },
};

// Human-readable action labels for error messages
const ACTION_LABEL = {
  "pending→confirmed":   "Accept Order",
  "confirmed→processing": "Start Processing",
  "processing→shipped":  "Mark as Shipped",
  "shipped→delivered":   "Confirm Delivery",
};

/**
 * Validate whether a status transition is allowed for a given actor role.
 *
 * @param {string} currentStatus
 * @param {string} requestedStatus
 * @param {"vendor"|"customer"|"admin"|"system"} actorRole
 * @returns {{ valid: true } | { valid: false, message: string, statusCode: number }}
 */
function validateTransition(currentStatus, requestedStatus, actorRole) {
  const current = currentStatus?.toLowerCase();
  const requested = requestedStatus?.toLowerCase();

  const rule = ALLOWED_TRANSITIONS[current];

  if (!rule) {
    return {
      valid: false,
      message: `Unknown current order status: "${current}"`,
      statusCode: 400,
    };
  }

  if (!rule.next.includes(requested)) {
    // Give a helpful message explaining what IS available
    const available = rule.next.length
      ? rule.next.join(", ")
      : "no further transitions — order is complete";

    return {
      valid: false,
      message: `Cannot move order from "${current}" to "${requested}". Available: ${available}.`,
      statusCode: 422,
    };
  }

  // Check actor ownership
  const requiredActor = rule.actor;
  if (requiredActor && requiredActor !== actorRole && actorRole !== "admin") {
    const label = ACTION_LABEL[`${current}→${requested}`] || `${current}→${requested}`;
    return {
      valid: false,
      message: `Only a ${requiredActor} can perform "${label}". You are authenticated as: ${actorRole}.`,
      statusCode: 403,
    };
  }

  return { valid: true };
}

/**
 * Build a status history entry to push onto order.statusHistory.
 */
function buildHistoryEntry({ previousStatus, newStatus, changedBy, changedByRole, reason }) {
  return {
    previousStatus,
    newStatus,
    changedBy,
    changedByRole,
    reason: reason || null,
    createdAt: new Date(),
  };
}

/**
 * Apply a validated transition to an order document in-place.
 * Caller is responsible for calling validateTransition() first.
 *
 * Sets:
 *  - order.orderStatus
 *  - The relevant timestamp (confirmedAt, processedAt, shippedAt, deliveredAt)
 *  - Pushes to order.statusHistory
 */
function applyTransition(order, newStatus, { changedBy, changedByRole, reason } = {}) {
  const prev = order.orderStatus;

  order.statusHistory = order.statusHistory || [];
  order.statusHistory.push(
    buildHistoryEntry({ previousStatus: prev, newStatus, changedBy, changedByRole, reason })
  );

  order.orderStatus     = newStatus;
  order.orderUpdateDate = new Date();

  // Set milestone timestamps
  const ts = new Date();
  if (newStatus === "confirmed")  order.confirmedAt  = ts;
  if (newStatus === "processing") order.processedAt  = ts;
  if (newStatus === "shipped")    order.shippedAt    = ts;
  if (newStatus === "delivered")  order.deliveredAt  = ts;
}

module.exports = { ALLOWED_TRANSITIONS, validateTransition, applyTransition, buildHistoryEntry };
