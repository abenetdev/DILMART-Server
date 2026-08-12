/**
 * Return Request State Machine
 *
 * Single source of truth for all valid return status transitions.
 * Every status update must go through validateReturnTransition().
 */

// ── Valid statuses (customer-visible labels) ──────────────────────────────
const RETURN_STATUSES = [
  "requested",
  "vendor_reviewing",
  "approved",
  "rejected",
  "escalated",
  "return_pending",
  "return_shipped",
  "return_received",
  "under_inspection",
  "refund_processing",
  "replacement_processing",
  "refunded",
  "completed",
  "cancelled",
];

// ── Transition table: { next: [], actors: [] } ────────────────────────────
// "admin" can always override unless the state is terminal
const RETURN_TRANSITIONS = {
  requested:              { next: ["vendor_reviewing", "cancelled"],            actors: ["system", "customer"] },
  vendor_reviewing:       { next: ["approved", "rejected", "escalated"],        actors: ["vendor", "system", "admin"] },
  approved:               { next: ["return_pending", "escalated"],              actors: ["customer", "admin"] },
  rejected:               { next: ["escalated", "cancelled"],                   actors: ["customer", "admin"] },
  escalated:              { next: ["approved", "rejected", "refund_processing"], actors: ["admin"] },
  return_pending:         { next: ["return_shipped", "cancelled"],              actors: ["customer", "admin"] },
  return_shipped:         { next: ["return_received"],                          actors: ["vendor", "admin"] },
  return_received:        { next: ["under_inspection"],                         actors: ["vendor", "admin"] },
  under_inspection:       { next: ["refund_processing", "replacement_processing", "rejected"], actors: ["vendor", "admin"] },
  refund_processing:      { next: ["refunded"],                                 actors: ["admin", "system"] },
  replacement_processing: { next: ["completed"],                                actors: ["vendor", "admin"] },
  refunded:               { next: [],                                           actors: [] },   // terminal
  completed:              { next: [],                                           actors: [] },   // terminal
  cancelled:              { next: [],                                           actors: [] },   // terminal
};

/**
 * Validate a status transition.
 * @param {string} current
 * @param {string} requested
 * @param {"customer"|"vendor"|"admin"|"system"} actorRole
 * @returns {{ valid: true } | { valid: false, message: string, statusCode: number }}
 */
function validateReturnTransition(current, requested, actorRole) {
  const rule = RETURN_TRANSITIONS[current];
  if (!rule) {
    return { valid: false, message: `Unknown return status: "${current}"`, statusCode: 400 };
  }
  if (!rule.next.includes(requested)) {
    const available = rule.next.length ? rule.next.join(", ") : "none (terminal state)";
    return {
      valid: false,
      message: `Cannot move return from "${current}" to "${requested}". Available: ${available}.`,
      statusCode: 422,
    };
  }
  if (!rule.actors.includes(actorRole) && actorRole !== "admin") {
    return {
      valid: false,
      message: `Actor "${actorRole}" cannot perform this transition.`,
      statusCode: 403,
    };
  }
  return { valid: true };
}

/**
 * Apply a validated transition in-place on a ReturnRequest document.
 * Pushes a timeline entry automatically.
 */
function applyReturnTransition(returnReq, newStatus, { actorId, actorRole, action, description, metadata } = {}) {
  const prev = returnReq.status;
  returnReq.timeline = returnReq.timeline || [];
  returnReq.timeline.push({
    actorId,
    actorRole,
    action:      action || `Status changed: ${prev} → ${newStatus}`,
    description: description || "",
    metadata:    metadata || {},
    createdAt:   new Date(),
  });
  returnReq.status = newStatus;
  returnReq.updatedAt = new Date();

  // Set resolvedAt for terminal states
  if (["refunded", "completed", "cancelled", "rejected"].includes(newStatus)) {
    returnReq.resolvedAt = new Date();
  }
}

module.exports = { RETURN_STATUSES, RETURN_TRANSITIONS, validateReturnTransition, applyReturnTransition };
