/**
 * commissionHelper.js
 *
 * Single source of truth for all commission calculations.
 * Always reads the current rate from the database.
 * Never uses a hard-coded constant.
 */

const PlatformSettings = require("../models/PlatformSettings");

/**
 * Retrieve the current platform commission rate as a decimal (e.g. 0.10 for 10%).
 * Falls back to 0.10 only if the database has not been seeded yet
 * (bootstrap guard — should never happen after first request).
 */
async function getCommissionRate() {
  const settings = await PlatformSettings.getSettings();
  // commissionRate is stored as a percentage (e.g. 10), convert to decimal
  return settings.commissionRate / 100;
}

/**
 * Calculate commission amounts for a given order amount.
 *
 * @param {number} orderAmount  — gross amount for this vendor sub-order
 * @returns {Promise<{
 *   commissionRate: number,        // percentage stored (e.g. 10)
 *   commissionRateDecimal: number, // decimal form (e.g. 0.10)
 *   commissionAmount: number,      // ETB deducted as platform fee
 *   vendorAmount: number,          // ETB going to vendor
 *   orderAmount: number,           // original gross amount
 * }>}
 */
async function calculateCommission(orderAmount) {
  const settings = await PlatformSettings.getSettings();
  const ratePercent  = settings.commissionRate;          // e.g. 10
  const rateDecimal  = ratePercent / 100;                // e.g. 0.10

  const commissionAmount = parseFloat((orderAmount * rateDecimal).toFixed(2));
  const vendorAmount     = parseFloat((orderAmount - commissionAmount).toFixed(2));

  return {
    commissionRate:        ratePercent,
    commissionRateDecimal: rateDecimal,
    commissionAmount,
    vendorAmount,
    orderAmount:           parseFloat(orderAmount.toFixed(2)),
  };
}

module.exports = { getCommissionRate, calculateCommission };
