const ReturnRequest = require("../../models/ReturnRequest");
const { validateReturnTransition, applyReturnTransition } = require("../../helpers/returnStateMachine");
const { RETURN_POLICY } = require("../../config/returnPolicy");
const { notifyReturnApproved, notifyReturnRejected, notifyVendorTimeout } = require("../../services/notificationService");

function getVendorId(req) {
  return req.user?.id || req.user?._id;
}

// Auto-escalate requests where vendor deadline has passed (lazy check)
async function autoEscalateIfNeeded(returnReq) {
  if (
    returnReq.status === "vendor_reviewing" &&
    returnReq.vendorResponseDeadline &&
    new Date() > returnReq.vendorResponseDeadline
  ) {
    applyReturnTransition(returnReq, "escalated", {
      actorId: null, actorRole: "system",
      action: "Auto-escalated due to vendor timeout",
      description: `Vendor did not respond within ${RETURN_POLICY.VENDOR_RESPONSE_HOURS} hours.`,
    });
    await returnReq.save();
    const orderNum = returnReq.orderId?.toString().slice(-8).toUpperCase() || "?";
    notifyVendorTimeout({
      adminId: process.env.ADMIN_NOTIFICATION_ID || returnReq.vendorId,
      returnId: returnReq._id, orderNumber: orderNum,
    }).catch(console.error);
    return true;
  }
  return false;
}

// ── GET /api/vendor/returns ───────────────────────────────────────────────
const listVendorReturns = async (req, res) => {
  try {
    const vendorId = getVendorId(req);
    const { status, search } = req.query;
    const query = { vendorId };
    if (status && status !== "all") query.status = status;

    let requests = await ReturnRequest.find(query)
      .populate("orderId",    "cartItems totalAmount orderDate customerName vendorOrderId parentOrderId orderGroupId")
      .populate("customerId", "userName email")
      .sort({ createdAt: -1 })
      .lean();

    if (search) {
      const s = search.toLowerCase();
      requests = requests.filter((r) =>
        r.orderId?._id?.toString().includes(s) ||
        r.customerId?.userName?.toLowerCase().includes(s) ||
        r.reason?.includes(s)
      );
    }

    // Determine which orderGroupIds are multi-vendor
    const mongoose = require("mongoose");
    const Order    = require("../../models/Order");
    const uniqueGroupIds = [...new Set(
      requests.map((r) => r.orderId?.orderGroupId?.toString()).filter(Boolean)
    )];
    const multiVendorGroupIds = new Set();
    if (uniqueGroupIds.length) {
      const oids = uniqueGroupIds
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));
      const counts = await Order.aggregate([
        { $match: { orderGroupId: { $in: oids } } },
        { $group: { _id: "$orderGroupId", count: { $sum: 1 } } },
      ]);
      counts.forEach((c) => { if (c.count > 1) multiVendorGroupIds.add(c._id.toString()); });
    }

    requests = requests.map((r) => {
      if (!r.orderId) return r;
      const gk = r.orderId.orderGroupId?.toString();
      return { ...r, orderId: { ...r.orderId, isMultiVendor: !!(gk && multiVendorGroupIds.has(gk)) } };
    });

    return res.status(200).json({ success: true, data: requests, count: requests.length });
  } catch (e) {
    console.error("listVendorReturns:", e);
    res.status(500).json({ success: false, message: "Server error." });
  }
};

// ── GET /api/vendor/returns/:id ───────────────────────────────────────────
const getVendorReturnDetail = async (req, res) => {
  try {
    const vendorId  = getVendorId(req);
    const returnReq = await ReturnRequest.findOne({ _id: req.params.id, vendorId })
      .populate("orderId",    "cartItems totalAmount orderDate customerName addressInfo vendorOrderId parentOrderId orderGroupId")
      .populate("customerId", "userName email");
    if (!returnReq) return res.status(404).json({ success: false, message: "Not found." });

    // Lazy auto-escalation check
    await autoEscalateIfNeeded(returnReq);

    // Inject isMultiVendor flag
    const mongoose = require("mongoose");
    const Order    = require("../../models/Order");
    const groupKey = returnReq.orderId?.orderGroupId?.toString();
    let isMultiVendor = false;
    if (groupKey && mongoose.Types.ObjectId.isValid(groupKey)) {
      const siblingCount = await Order.countDocuments({ orderGroupId: new mongoose.Types.ObjectId(groupKey) });
      isMultiVendor = siblingCount > 1;
    }
    const data = returnReq.toObject ? returnReq.toObject() : returnReq;
    if (data.orderId) data.orderId.isMultiVendor = isMultiVendor;

    return res.status(200).json({ success: true, data });
  } catch (e) {
    console.error("getVendorReturnDetail:", e);
    res.status(500).json({ success: false, message: "Server error." });
  }
};

// ── POST /api/vendor/returns/:id/approve ─────────────────────────────────
const approveReturn = async (req, res) => {
  try {
    const vendorId  = getVendorId(req);
    const returnReq = await ReturnRequest.findOne({ _id: req.params.id, vendorId });
    if (!returnReq) return res.status(404).json({ success: false, message: "Not found." });

    const check = validateReturnTransition(returnReq.status, "approved", "vendor");
    if (!check.valid) return res.status(check.statusCode).json({ success: false, message: check.message });

    returnReq.vendorDecision   = "approved";
    returnReq.vendorDecisionAt = new Date();
    // Set return deadline for customer to ship back
    const deadlineMs = RETURN_POLICY.RETURN_SHIPMENT_HOURS * 60 * 60 * 1000;
    returnReq.returnDeadline = new Date(Date.now() + deadlineMs);

    applyReturnTransition(returnReq, "approved", {
      actorId: vendorId, actorRole: "vendor",
      action: "Vendor approved return request",
      description: req.body.note || "",
    });
    await returnReq.save();

    notifyReturnApproved({ customerId: returnReq.customerId, returnId: returnReq._id }).catch(console.error);
    return res.status(200).json({ success: true, message: "Return request approved.", data: returnReq });
  } catch (e) {
    console.error("approveReturn:", e);
    res.status(500).json({ success: false, message: "Server error." });
  }
};

// ── POST /api/vendor/returns/:id/reject ──────────────────────────────────
const rejectReturn = async (req, res) => {
  try {
    const vendorId  = getVendorId(req);
    const { reason } = req.body;
    if (!reason?.trim()) {
      return res.status(400).json({ success: false, message: "Rejection reason is required." });
    }
    const returnReq = await ReturnRequest.findOne({ _id: req.params.id, vendorId });
    if (!returnReq) return res.status(404).json({ success: false, message: "Not found." });

    const check = validateReturnTransition(returnReq.status, "rejected", "vendor");
    if (!check.valid) return res.status(check.statusCode).json({ success: false, message: check.message });

    returnReq.vendorDecision       = "rejected";
    returnReq.vendorDecisionReason = reason.trim();
    returnReq.vendorDecisionAt     = new Date();

    applyReturnTransition(returnReq, "rejected", {
      actorId: vendorId, actorRole: "vendor",
      action: "Vendor rejected return request",
      description: reason.trim(),
    });
    await returnReq.save();

    notifyReturnRejected({ customerId: returnReq.customerId, returnId: returnReq._id, reason: reason.trim() }).catch(console.error);
    return res.status(200).json({ success: true, message: "Return request rejected.", data: returnReq });
  } catch (e) {
    console.error("rejectReturn:", e);
    res.status(500).json({ success: false, message: "Server error." });
  }
};

// ── POST /api/vendor/returns/:id/confirm-received ────────────────────────
const confirmReturnReceived = async (req, res) => {
  try {
    const vendorId  = getVendorId(req);
    const returnReq = await ReturnRequest.findOne({ _id: req.params.id, vendorId });
    if (!returnReq) return res.status(404).json({ success: false, message: "Not found." });

    const check = validateReturnTransition(returnReq.status, "return_received", "vendor");
    if (!check.valid) return res.status(check.statusCode).json({ success: false, message: check.message });

    returnReq.shipment.receivedAt = new Date();
    applyReturnTransition(returnReq, "return_received", {
      actorId: vendorId, actorRole: "vendor",
      action: "Vendor confirmed return item received",
    });
    // Immediately move to under_inspection
    applyReturnTransition(returnReq, "under_inspection", {
      actorId: vendorId, actorRole: "vendor",
      action: "Inspection started",
    });
    await returnReq.save();
    return res.status(200).json({ success: true, message: "Return received and under inspection.", data: returnReq });
  } catch (e) {
    console.error("confirmReturnReceived:", e);
    res.status(500).json({ success: false, message: "Server error." });
  }
};

// ── POST /api/vendor/returns/:id/submit-inspection ───────────────────────
const submitInspectionResult = async (req, res) => {
  try {
    const vendorId  = getVendorId(req);
    const { result, note } = req.body; // result: "refund" | "replacement" | "rejected"
    if (!result) return res.status(400).json({ success: false, message: "Inspection result is required." });

    const returnReq = await ReturnRequest.findOne({ _id: req.params.id, vendorId });
    if (!returnReq) return res.status(404).json({ success: false, message: "Not found." });

    const targetMap = { refund: "refund_processing", replacement: "replacement_processing", rejected: "rejected" };
    const target = targetMap[result];
    if (!target) return res.status(400).json({ success: false, message: "Invalid result value." });

    const check = validateReturnTransition(returnReq.status, target, "vendor");
    if (!check.valid) return res.status(check.statusCode).json({ success: false, message: check.message });

    applyReturnTransition(returnReq, target, {
      actorId: vendorId, actorRole: "vendor",
      action: `Inspection result: ${result}`,
      description: note || "",
    });
    await returnReq.save();
    return res.status(200).json({ success: true, message: "Inspection result submitted.", data: returnReq });
  } catch (e) {
    console.error("submitInspectionResult:", e);
    res.status(500).json({ success: false, message: "Server error." });
  }
};

module.exports = {
  listVendorReturns, getVendorReturnDetail,
  approveReturn, rejectReturn,
  confirmReturnReceived, submitInspectionResult,
};
