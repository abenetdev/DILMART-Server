const ReturnRequest   = require("../../models/ReturnRequest");
const Order           = require("../../models/Order");
const { checkReturnEligibility, getEligibilityDetails } = require("../../helpers/returnEligibility");
const { validateReturnTransition, applyReturnTransition } = require("../../helpers/returnStateMachine");
const { calcReturnDeadline, calcVendorResponseDeadline, RETURN_POLICY } = require("../../config/returnPolicy");
const { multiMediaUploadUtil } = require("../../helpers/cloudinary");
const { notifyReturnSubmitted, notifyReturnEscalated, notifyVendorReturnShipped } = require("../../services/notificationService");
const Store = require("../../models/Store");

// ── POST /api/shop/returns — create return request ────────────────────────
const createReturnRequest = async (req, res) => {
  try {
    const customerId = req.user.id;
    const { orderId, reason, description, requestedResolution } = req.body;

    if (!orderId || !reason || !description || !requestedResolution) {
      return res.status(400).json({ success: false, message: "orderId, reason, description, and requestedResolution are required." });
    }

    // Load order and verify ownership
    const order = await Order.findById(orderId);
    if (!order) return res.status(404).json({ success: false, message: "Order not found." });
    if (order.userId.toString() !== customerId) {
      return res.status(403).json({ success: false, message: "Not your order." });
    }

    // Prevent duplicate active requests
    const existing = await ReturnRequest.findOne({ orderId });
    if (existing) {
      return res.status(409).json({
        success: false,
        message: "A return request already exists for this order.",
        data: { returnId: existing._id, status: existing.status },
      });
    }

    // Check eligibility
    const eligibility = checkReturnEligibility(order, reason);
    if (!eligibility.eligible) {
      return res.status(422).json({ success: false, message: eligibility.reason });
    }

    // Handle evidence uploads
    const evidence = [];
    if (req.files?.length) {
      if (req.files.length > RETURN_POLICY.MAX_EVIDENCE_FILES) {
        return res.status(400).json({ success: false, message: `Maximum ${RETURN_POLICY.MAX_EVIDENCE_FILES} files allowed.` });
      }
      const uploaded = await multiMediaUploadUtil(req.files);
      uploaded.forEach((u) => evidence.push({
        fileUrl:    u.url,
        fileType:   u.resourceType,
        uploadedBy: customerId,
        createdAt:  new Date(),
      }));
    }

    const deliveredAt = order.deliveredAt || order.deliveryConfirmedAt || order.orderUpdateDate;
    const returnDeadlineForReason = calcReturnDeadline(deliveredAt, reason);
    const vendorResponseDeadline  = calcVendorResponseDeadline(new Date());

    const returnReq = new ReturnRequest({
      orderId,
      customerId,
      vendorId:             order.vendorId,
      reason,
      description,
      requestedResolution,
      requestedAmount:      order.totalAmount,
      status:               "requested",
      returnDeadline:       returnDeadlineForReason,
      vendorResponseDeadline,
      evidence,
      timeline: [{
        actorId:     customerId,
        actorRole:   "customer",
        action:      "Return request submitted",
        description: `Reason: ${reason}. Resolution requested: ${requestedResolution}.`,
        createdAt:   new Date(),
      }],
    });

    // Immediately move to vendor_reviewing
    applyReturnTransition(returnReq, "vendor_reviewing", {
      actorId: null, actorRole: "system",
      action: "Assigned to vendor for review",
      description: "Awaiting vendor response.",
    });

    await returnReq.save();

    // Notify vendor
    const orderNumber = order._id.toString().slice(-8).toUpperCase();
    const customerName = order.customerName || req.user.userName || "Customer";
    notifyReturnSubmitted({
      vendorId: order.vendorId, returnId: returnReq._id, orderId, orderNumber, customerName,
    }).catch(console.error);

    return res.status(201).json({ success: true, message: "Return request submitted.", data: returnReq });
  } catch (e) {
    console.error("createReturnRequest:", e);
    res.status(500).json({ success: false, message: "Server error." });
  }
};

// ── GET /api/shop/returns — list own requests ─────────────────────────────
const listMyReturnRequests = async (req, res) => {
  try {
    const customerId = req.user.id;
    const { status } = req.query;
    const query = { customerId };
    if (status && status !== "all") query.status = status;
    const requests = await ReturnRequest.find(query).sort({ createdAt: -1 }).lean();
    return res.status(200).json({ success: true, data: requests });
  } catch (e) {
    console.error("listMyReturnRequests:", e);
    res.status(500).json({ success: false, message: "Server error." });
  }
};

// ── GET /api/shop/returns/:id — get single request ────────────────────────
const getMyReturnRequest = async (req, res) => {
  try {
    const customerId = req.user.id;
    const returnReq  = await ReturnRequest.findById(req.params.id)
      .populate("orderId", "cartItems totalAmount orderDate customerName")
      .lean();
    if (!returnReq) return res.status(404).json({ success: false, message: "Return request not found." });
    if (returnReq.customerId.toString() !== customerId) {
      return res.status(403).json({ success: false, message: "Unauthorized." });
    }
    return res.status(200).json({ success: true, data: returnReq });
  } catch (e) {
    console.error("getMyReturnRequest:", e);
    res.status(500).json({ success: false, message: "Server error." });
  }
};

// ── GET /api/shop/returns/eligibility/:orderId ────────────────────────────
const checkOrderEligibility = async (req, res) => {
  try {
    const customerId = req.user.id;
    const order = await Order.findById(req.params.orderId);
    if (!order) return res.status(404).json({ success: false, message: "Order not found." });
    if (order.userId.toString() !== customerId) {
      return res.status(403).json({ success: false, message: "Not your order." });
    }
    const existing = await ReturnRequest.findOne({ orderId: order._id }).lean();
    const details  = getEligibilityDetails(order);
    return res.status(200).json({ success: true, data: { eligibility: details, existingRequest: existing || null } });
  } catch (e) {
    console.error("checkOrderEligibility:", e);
    res.status(500).json({ success: false, message: "Server error." });
  }
};

// ── POST /api/shop/returns/:id/cancel ─────────────────────────────────────
const cancelReturnRequest = async (req, res) => {
  try {
    const customerId = req.user.id;
    const returnReq  = await ReturnRequest.findById(req.params.id);
    if (!returnReq) return res.status(404).json({ success: false, message: "Return request not found." });
    if (returnReq.customerId.toString() !== customerId) {
      return res.status(403).json({ success: false, message: "Unauthorized." });
    }
    const check = validateReturnTransition(returnReq.status, "cancelled", "customer");
    if (!check.valid) return res.status(check.statusCode).json({ success: false, message: check.message });

    applyReturnTransition(returnReq, "cancelled", {
      actorId: customerId, actorRole: "customer",
      action: "Cancelled by customer", description: req.body.reason || "",
    });
    await returnReq.save();
    return res.status(200).json({ success: true, message: "Return request cancelled.", data: returnReq });
  } catch (e) {
    console.error("cancelReturnRequest:", e);
    res.status(500).json({ success: false, message: "Server error." });
  }
};

// ── POST /api/shop/returns/:id/escalate ───────────────────────────────────
const escalateReturnRequest = async (req, res) => {
  try {
    const customerId = req.user.id;
    const returnReq  = await ReturnRequest.findById(req.params.id);
    if (!returnReq) return res.status(404).json({ success: false, message: "Return request not found." });
    if (returnReq.customerId.toString() !== customerId) {
      return res.status(403).json({ success: false, message: "Unauthorized." });
    }
    const check = validateReturnTransition(returnReq.status, "escalated", "customer");
    if (!check.valid) return res.status(check.statusCode).json({ success: false, message: check.message });

    applyReturnTransition(returnReq, "escalated", {
      actorId: customerId, actorRole: "customer",
      action: "Escalated to DilMart admin",
      description: req.body.reason || "Customer requested admin review.",
    });
    await returnReq.save();

    // Notify admin (use first admin found — or could be a global admin ID from env)
    const orderNum = returnReq.orderId?.toString().slice(-8).toUpperCase() || "?";
    notifyReturnEscalated({ adminId: process.env.ADMIN_NOTIFICATION_ID || returnReq.vendorId, returnId: returnReq._id, orderNumber: orderNum }).catch(console.error);

    return res.status(200).json({ success: true, message: "Request escalated to DilMart support.", data: returnReq });
  } catch (e) {
    console.error("escalateReturnRequest:", e);
    res.status(500).json({ success: false, message: "Server error." });
  }
};

// ── POST /api/shop/returns/:id/ship-return ────────────────────────────────
const submitReturnShipment = async (req, res) => {
  try {
    const customerId = req.user.id;
    const { courier, trackingNumber } = req.body;
    const returnReq = await ReturnRequest.findById(req.params.id);
    if (!returnReq) return res.status(404).json({ success: false, message: "Return request not found." });
    if (returnReq.customerId.toString() !== customerId) {
      return res.status(403).json({ success: false, message: "Unauthorized." });
    }
    const check = validateReturnTransition(returnReq.status, "return_shipped", "customer");
    if (!check.valid) return res.status(check.statusCode).json({ success: false, message: check.message });

    returnReq.shipment.courier        = courier || "";
    returnReq.shipment.trackingNumber = trackingNumber || "";
    returnReq.shipment.shippedAt      = new Date();

    applyReturnTransition(returnReq, "return_shipped", {
      actorId: customerId, actorRole: "customer",
      action: "Customer shipped return item",
      description: `Courier: ${courier || "unspecified"}. Tracking: ${trackingNumber || "none"}.`,
    });
    await returnReq.save();

    notifyVendorReturnShipped({ vendorId: returnReq.vendorId, returnId: returnReq._id, trackingNumber }).catch(console.error);

    return res.status(200).json({ success: true, message: "Shipment details submitted.", data: returnReq });
  } catch (e) {
    console.error("submitReturnShipment:", e);
    res.status(500).json({ success: false, message: "Server error." });
  }
};

module.exports = {
  createReturnRequest, listMyReturnRequests, getMyReturnRequest,
  checkOrderEligibility, cancelReturnRequest, escalateReturnRequest,
  submitReturnShipment,
};
