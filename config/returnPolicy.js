/**
 * Centralized Return & Refund Policy Configuration
 *
 * All deadline values are in hours. Change here — nowhere else.
 * Admins can extend this config without touching controller logic.
 */

const RETURN_POLICY = {
  // ── Return window deadlines (in hours from delivery) ──────────────────
  RETURN_WINDOWS: {
    wrong_product:       7 * 24,   // 168 hours = 7 days
    damaged_product:     7 * 24,
    defective_product:   7 * 24,
    not_as_described:    7 * 24,
    missing_parts:       48,       // 48 hours = 2 days
    not_delivered:       null,     // No fixed window — opens after estimated delivery passes
    other:               7 * 24,
  },

  // ── Process deadlines (in hours) ──────────────────────────────────────
  VENDOR_RESPONSE_HOURS:    48,    // Vendor must respond before auto-escalation
  RETURN_SHIPMENT_HOURS:    7 * 24,// Customer must ship return within 7 days of approval
  VENDOR_INSPECTION_HOURS:  72,    // 3 business days
  ADMIN_REVIEW_HOURS:       120,   // 5 business days

  // ── Change-of-mind deduction ─────────────────────────────────────────
  CHANGE_OF_MIND_DEDUCTION_RATE: 0.20,  // 20% deducted from refund

  // ── Evidence upload limits ────────────────────────────────────────────
  MAX_EVIDENCE_FILES: 5,
  MAX_FILE_SIZE_MB:   20,
};

/**
 * Get the return window in hours for a given reason.
 * Returns null for reasons with no fixed deadline (e.g. not_delivered).
 */
function getReturnWindowHours(reason) {
  return RETURN_POLICY.RETURN_WINDOWS[reason] ?? RETURN_POLICY.RETURN_WINDOWS.other;
}

/**
 * Calculate the return deadline Date from a delivery timestamp.
 * Returns null for not_delivered (eligibility determined differently).
 */
function calcReturnDeadline(deliveredAt, reason) {
  const windowHours = getReturnWindowHours(reason);
  if (!windowHours || !deliveredAt) return null;
  return new Date(new Date(deliveredAt).getTime() + windowHours * 60 * 60 * 1000);
}

/**
 * Calculate the vendor response deadline from request creation time.
 */
function calcVendorResponseDeadline(createdAt = new Date()) {
  return new Date(
    new Date(createdAt).getTime() + RETURN_POLICY.VENDOR_RESPONSE_HOURS * 60 * 60 * 1000
  );
}

module.exports = { RETURN_POLICY, getReturnWindowHours, calcReturnDeadline, calcVendorResponseDeadline };
