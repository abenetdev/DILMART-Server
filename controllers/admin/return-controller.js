const ReturnRequest = require("../../models/ReturnRequest");
const { validateReturnTransition, applyReturnTransition } = require("../../helpers/returnStateMachine");
const { RETURN_POLICY } = require("../../config/returnPolicy");
const { processRefund } = require("../../helpers/refundWallet");
const {
  notifyReturnApproved, notifyReturnRejected,
  notifyRefundProcessed,
} = require("../../services/notificationService");

// ── GET /api/admin/returns ────────────────────────────────────────────────
const listAllReturns = async (req, res) => {
  try {
    const { status, vendorId, customerId, search, startDate, endDate, page = 1, limit = 20 } = req.query;
    const query = {};
    if (status && status !== "all") query.status = status;
    if (vendorId)   query.vendorId   = vendorId;
    if (customerId) query.customerId = customerId;
    if (startDate || endDate) {
      query.createdAt = {};
      if (startDate) query.createdAt.$gte = new Date(startDate);
      if (endDate)   query.createdAt.$lte = new Date(endDate);
    }

    const skip  = (parseInt(page) - 1) * parseInt(limit);
    const total = await ReturnRequest.countDocuments(query);
    let requests = await ReturnRequest.find(query)
      .populate("orderId",    "cartItems totalAmount orderDate customerName")
      .populate("customerId", "userName email")
      .populate("vendorId",   "userName email")
      .sort({ createdAt: -1 })
      .skip(skip).limit(parseInt(limit))
      .lean();

    if (search) {
      const s = search.toLowerCase();
      requests = requests.filter((r) =>
        r._id.toString().includes(s) ||
        r.orderId?._id?.toString().includes(s) ||
        r.customerId?.userName?.toLowerCase().includes(s) ||
        r.customerId?.email?.toLowerCase().includes(s)
      );
    }
    return res.status(200).json({ success: true, data: requests, count: requests.length, total,
      pagination: { page: parseInt(page), limit: parseInt(limit), totalPages: Math.ceil(total / limit) },
    });
  } catch (e) {
    console.error("listAllReturns:", e);
    res.status(500).json({ success: false, message: "Server error." });
  }
};

// ── GET /api/admin/returns/:id ────────────────────────────────────────────
const getReturnDetail = async (req, res) => {
  try {
    const returnReq = await ReturnRequest.findById(req.params.id)
      .populate("orderId",    "cartItems totalAmount orderDate customerName addressInfo paymentStatus escrowReleased")
      .populate("customerId", "userName email")
      .populate("vendorId",   "userName email");
    if (!returnReq) return res.status(404).json({ success: false, message: "Return request not found." });
    return res.status(200).json({ success: true, data: returnReq });
  } catch (e) {
    console.error("getReturnDetail:", e);
    res.status(500).json({ success: false, message: "Server error." });
  }
};

// ── POST /api/admin/returns/:id/approve ──────────────────────────────────
const adminApproveReturn = async (req, res) => {
  try {
    const adminId   = req.user.id;
    const returnReq = await ReturnRequest.findById(req.params.id);
    if (!returnReq) return res.status(404).json({ success: false, message: "Not found." });

    const check = validateReturnTransition(returnReq.status, "approved", "admin");
    if (!check.valid) return res.status(check.statusCode).json({ success: false, message: check.message });

    returnReq.adminDecision   = "approved";
    returnReq.adminDecisionAt = new Date();
    returnReq.adminId         = adminId;
    const deadlineMs = RETURN_POLICY.RETURN_SHIPMENT_HOURS * 60 * 60 * 1000;
    returnReq.returnDeadline  = new Date(Date.now() + deadlineMs);

    applyReturnTransition(returnReq, "approved", {
      actorId: adminId, actorRole: "admin",
      action: "Admin approved return request",
      description: req.body.note || "",
    });
    await returnReq.save();
    notifyReturnApproved({ customerId: returnReq.customerId, returnId: returnReq._id }).catch(console.error);
    return res.status(200).json({ success: true, message: "Return approved.", data: returnReq });
  } catch (e) {
    console.error("adminApproveReturn:", e);
    res.status(500).json({ success: false, message: "Server error." });
  }
};

// ── POST /api/admin/returns/:id/reject ────────────────────────────────────
const adminRejectReturn = async (req, res) => {
  try {
    const adminId   = req.user.id;
    const { reason } = req.body;
    if (!reason?.trim()) return res.status(400).json({ success: false, message: "Rejection reason is required." });

    const returnReq = await ReturnRequest.findById(req.params.id);
    if (!returnReq) return res.status(404).json({ success: false, message: "Not found." });

    const check = validateReturnTransition(returnReq.status, "rejected", "admin");
    if (!check.valid) return res.status(check.statusCode).json({ success: false, message: check.message });

    returnReq.adminDecision       = "rejected";
    returnReq.adminDecisionReason = reason.trim();
    returnReq.adminDecisionAt     = new Date();
    returnReq.adminId             = adminId;

    applyReturnTransition(returnReq, "rejected", {
      actorId: adminId, actorRole: "admin",
      action: "Admin rejected return request",
      description: reason.trim(),
    });
    await returnReq.save();
    notifyReturnRejected({ customerId: returnReq.customerId, returnId: returnReq._id, reason: reason.trim() }).catch(console.error);
    return res.status(200).json({ success: true, message: "Return rejected.", data: returnReq });
  } catch (e) {
    console.error("adminRejectReturn:", e);
    res.status(500).json({ success: false, message: "Server error." });
  }
};

// ── POST /api/admin/returns/:id/approve-refund ────────────────────────────
const adminApproveRefund = async (req, res) => {
  try {
    const adminId = req.user.id;
    const { approvedAmount, changeOfMind } = req.body;
    if (!approvedAmount || isNaN(parseFloat(approvedAmount))) {
      return res.status(400).json({ success: false, message: "approvedAmount is required." });
    }

    const returnReq = await ReturnRequest.findById(req.params.id);
    if (!returnReq) return res.status(404).json({ success: false, message: "Not found." });

    const check = validateReturnTransition(returnReq.status, "refund_processing", "admin");
    if (!check.valid) return res.status(check.statusCode).json({ success: false, message: check.message });

    let finalAmount = parseFloat(approvedAmount);

    // Apply 20% change-of-mind deduction if flagged
    if (changeOfMind) {
      finalAmount = parseFloat((finalAmount * (1 - RETURN_POLICY.CHANGE_OF_MIND_DEDUCTION_RATE)).toFixed(2));
      returnReq.changeOfMindDeduction = true;
    }

    returnReq.approvedAmount  = finalAmount;
    returnReq.adminDecision   = "approved";
    returnReq.adminDecisionAt = new Date();
    returnReq.adminId         = adminId;

    applyReturnTransition(returnReq, "refund_processing", {
      actorId: adminId, actorRole: "admin",
      action: "Admin approved refund",
      description: `Approved amount: ETB ${finalAmount}${changeOfMind ? " (20% change-of-mind deduction applied)" : ""}.`,
      metadata: { approvedAmount: finalAmount, changeOfMind: !!changeOfMind },
    });
    await returnReq.save();
    return res.status(200).json({ success: true, message: "Refund approved. Ready to process.", data: returnReq });
  } catch (e) {
    console.error("adminApproveRefund:", e);
    res.status(500).json({ success: false, message: "Server error." });
  }
};

// ── POST /api/admin/returns/:id/process-refund ────────────────────────────
const adminProcessRefund = async (req, res) => {
  try {
    const adminId   = req.user.id;
    const returnReq = await ReturnRequest.findById(req.params.id)
      .populate("orderId", "paymentStatus escrowReleased vendorId totalAmount");
    if (!returnReq) return res.status(404).json({ success: false, message: "Not found." });

    if (returnReq.status !== "refund_processing") {
      return res.status(422).json({ success: false, message: "Return must be in refund_processing status." });
    }
    if (!returnReq.approvedAmount || returnReq.approvedAmount <= 0) {
      return res.status(422).json({ success: false, message: "No approved amount set. Call approve-refund first." });
    }

    const result = await processRefund({
      vendorId:       returnReq.vendorId,
      orderId:        returnReq.orderId._id || returnReq.orderId,
      approvedAmount: returnReq.approvedAmount,
      returnId:       returnReq._id.toString(),
      adminId,
    });

    if (!result.success) {
      return res.status(400).json({ success: false, message: result.error || "Refund processing failed." });
    }

    returnReq.refundedAmount = returnReq.approvedAmount;

    applyReturnTransition(returnReq, "refunded", {
      actorId: adminId, actorRole: "admin",
      action: "Refund executed",
      description: `ETB ${returnReq.approvedAmount} refunded to customer.`,
      metadata: { refundedAmount: returnReq.approvedAmount },
    });
    await returnReq.save();

    notifyRefundProcessed({ customerId: returnReq.customerId, returnId: returnReq._id, amount: returnReq.approvedAmount }).catch(console.error);
    return res.status(200).json({ success: true, message: "Refund processed successfully.", data: returnReq });
  } catch (e) {
    console.error("adminProcessRefund:", e);
    res.status(500).json({ success: false, message: "Server error." });
  }
};

// ── POST /api/admin/returns/:id/approve-replacement ──────────────────────
const adminApproveReplacement = async (req, res) => {
  try {
    const adminId   = req.user.id;
    const returnReq = await ReturnRequest.findById(req.params.id);
    if (!returnReq) return res.status(404).json({ success: false, message: "Not found." });

    const check = validateReturnTransition(returnReq.status, "replacement_processing", "admin");
    if (!check.valid) return res.status(check.statusCode).json({ success: false, message: check.message });

    returnReq.adminDecision   = "approved";
    returnReq.adminDecisionAt = new Date();
    returnReq.adminId         = adminId;

    applyReturnTransition(returnReq, "replacement_processing", {
      actorId: adminId, actorRole: "admin",
      action: "Admin approved replacement",
      description: req.body.note || "",
    });
    await returnReq.save();
    notifyReturnApproved({ customerId: returnReq.customerId, returnId: returnReq._id }).catch(console.error);
    return res.status(200).json({ success: true, message: "Replacement approved.", data: returnReq });
  } catch (e) {
    console.error("adminApproveReplacement:", e);
    res.status(500).json({ success: false, message: "Server error." });
  }
};

module.exports = {
  listAllReturns, getReturnDetail,
  adminApproveReturn, adminRejectReturn,
  adminApproveRefund, adminProcessRefund,
  adminApproveReplacement,
};
