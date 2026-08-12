/**
 * Refund Wallet Helper
 *
 * Handles financial side of approved refunds by adjusting existing
 * VendorWallet / WalletTransaction records.
 * Reuses the existing wallet architecture — no new models created.
 */

const { VendorWallet, WalletTransaction } = require("../models/VendorWallet");
const Order = require("../models/Order");

/**
 * Process a refund for an approved return request.
 *
 * Case A — escrow NOT released: SALE tx is still PENDING → reduce pendingBalance
 * Case B — escrow already released: reduce availableBalance → create ADJUSTMENT
 *
 * @param {Object} opts
 * @param {string} opts.vendorId
 * @param {string} opts.orderId
 * @param {number} opts.approvedAmount  — amount to refund (may be partial)
 * @param {string} opts.returnId        — for audit reference
 * @param {string} opts.adminId         — who approved
 * @returns {{ success: boolean, error?: string }}
 */
async function processRefund({ vendorId, orderId, approvedAmount, returnId, adminId }) {
  try {
    const vidStr = vendorId.toString();
    const oidStr = orderId.toString();

    if (!approvedAmount || approvedAmount <= 0) {
      return { success: false, error: "Approved amount must be greater than 0" };
    }

    const order = await Order.findById(oidStr);
    if (!order) return { success: false, error: "Order not found" };

    // Find the original SALE transaction for this order
    const saleTx = await WalletTransaction.findOne({
      vendorId: vidStr,
      type: "SALE",
      reference: oidStr,
    });

    const wallet = await VendorWallet.findOne({ vendorId: vidStr });
    if (!wallet) return { success: false, error: "Vendor wallet not found" };

    if (order.escrowReleased) {
      // Case B: escrow already in available balance
      if (wallet.availableBalance < approvedAmount) {
        // Allow partial coverage — create debt record
        const covered = Math.min(wallet.availableBalance, approvedAmount);
        wallet.availableBalance = Math.max(0, wallet.availableBalance - covered);
        await wallet.save();
      } else {
        wallet.availableBalance -= approvedAmount;
        await wallet.save();
      }
      await WalletTransaction.create({
        walletId: wallet._id, vendorId: vidStr,
        type: "ADJUSTMENT", amount: -approvedAmount, status: "COMPLETED",
        description: `Refund deduction — return request ${returnId}`,
        reference: returnId,
      });
    } else {
      // Case A: escrow still pending
      wallet.pendingBalance = Math.max(0, wallet.pendingBalance - approvedAmount);
      await wallet.save();
      if (saleTx && saleTx.status === "PENDING") {
        saleTx.amount = Math.max(0, saleTx.amount - approvedAmount);
        saleTx.description = `Adjusted for refund — return ${returnId}`;
        await saleTx.save();
      }
      await WalletTransaction.create({
        walletId: wallet._id, vendorId: vidStr,
        type: "REFUND", amount: -approvedAmount, status: "COMPLETED",
        description: `Refund processed — return request ${returnId}`,
        reference: returnId,
      });
    }

    // Mark order as refunded
    order.paymentStatus = "refunded";
    await order.save();

    return { success: true };
  } catch (e) {
    console.error("processRefund:", e);
    return { success: false, error: e.message };
  }
}

module.exports = { processRefund };
