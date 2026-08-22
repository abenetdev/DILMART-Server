const Order = require("../../models/Order");
const { getUserId, vendorOrderFilter } = require("../../helpers/vendor");
const { validateTransition, applyTransition } = require("../../helpers/orderStateMachine");

// ── Shared helper: load vendor-owned order by id ──────────────────────────
async function loadVendorOrder(orderId, vendorId) {
  return Order.findOne({ _id: orderId, ...vendorOrderFilter(vendorId) });
}

// ── GET /api/vendor/orders/get ─────────────────────────────────────────────
const getAllOrdersOfAllUsers = async (req, res) => {
  try {
    const vendorId = getUserId(req);
    if (!vendorId) {
      return res.status(401).json({ success: false, message: "Unauthorized vendor" });
    }

    const { status, search, startDate, endDate } = req.query;

    // Pagination — page is 1-indexed, limit defaults to 20
    const page  = Math.max(1, parseInt(req.query.page,  10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const skip  = (page - 1) * limit;

    const andConditions = [vendorOrderFilter(vendorId)];

    if (status && status !== "all") {
      andConditions.push({ orderStatus: status });
    }

    if (search) {
      const s = search.trim();
      andConditions.push({
        $or: [
          { vendorOrderId: { $regex: s, $options: "i" } },
          { parentOrderId: { $regex: s, $options: "i" } },
          { customerName:  { $regex: s, $options: "i" } },
        ],
      });
    }

    if (startDate && endDate) {
      andConditions.push({
        orderDate: { $gte: new Date(startDate), $lte: new Date(endDate) },
      });
    }

    const query = andConditions.length === 1 ? andConditions[0] : { $and: andConditions };

    // Run count + page fetch in parallel — single round-trip cost
    const [totalCount, orders] = await Promise.all([
      Order.countDocuments(query),
      Order.find(query)
        .populate("userId", "userName email")
        .sort({ orderDate: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    const hasNextPage = skip + orders.length < totalCount;

    const mapped = orders.map((o) => ({
      ...o,
      customerName: o.customerName || o.userId?.userName || "Guest",
    }));

    res.status(200).json({
      success: true,
      data: mapped,
      count: mapped.length,
      totalCount,
      page,
      limit,
      hasNextPage,
    });
  } catch (e) {
    console.error("getAllOrdersOfAllUsers:", e);
    res.status(500).json({ success: false, message: "Server error", error: e.message });
  }
};

// ── GET /api/vendor/orders/details/:id ────────────────────────────────────
const getOrderDetailsForVendor = async (req, res) => {
  try {
    const vendorId = getUserId(req);
    if (!vendorId) {
      return res.status(401).json({ success: false, message: "Unauthorized vendor" });
    }

    const order = await Order.findOne({ _id: req.params.id, ...vendorOrderFilter(vendorId) })
      .populate("userId", "userName email")
      .lean();

    if (!order) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    res.status(200).json({
      success: true,
      data: {
        ...order,
        customerName: order.customerName || order.userId?.userName || "Guest",
      },
    });
  } catch (e) {
    console.error("getOrderDetailsForVendor:", e);
    res.status(500).json({ success: false, message: "Server error", error: e.message });
  }
};

// ── Shared action handler ──────────────────────────────────────────────────
async function performVendorAction(req, res, targetStatus, successMessage) {
  try {
    const vendorId = getUserId(req);
    if (!vendorId) {
      return res.status(401).json({ success: false, message: "Unauthorized vendor" });
    }

    const order = await loadVendorOrder(req.params.id, vendorId);
    if (!order) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    // Gate: only act on paid orders (safety net — order should already be paid at this point)
    if (order.paymentStatus !== "paid") {
      return res.status(400).json({
        success: false,
        message: "Cannot update an unpaid order",
      });
    }

    const check = validateTransition(order.orderStatus, targetStatus, "vendor");
    if (!check.valid) {
      return res.status(check.statusCode).json({ success: false, message: check.message });
    }

    // For ship action — accept optional shipping details from body
    if (targetStatus === "shipped") {
      const { courierName = "", trackingNumber = "", shippedDate } = req.body;
      order.shippingInfo = {
        courierName:    courierName.trim(),
        trackingNumber: trackingNumber.trim(),
        shippedDate:    shippedDate ? new Date(shippedDate) : new Date(),
      };
    }

    applyTransition(order, targetStatus, {
      changedBy:     vendorId,
      changedByRole: "vendor",
    });

    await order.save();

    res.status(200).json({ success: true, message: successMessage, data: order });
  } catch (e) {
    console.error(`performVendorAction (→${targetStatus}):`, e);
    res.status(500).json({ success: false, message: "Server error", error: e.message });
  }
}

// ── POST /api/vendor/orders/:id/accept ────────────────────────────────────
// PENDING → CONFIRMED
const acceptOrder = (req, res) =>
  performVendorAction(req, res, "confirmed", "Order accepted successfully");

// ── POST /api/vendor/orders/:id/process ───────────────────────────────────
// CONFIRMED → PROCESSING
const processOrder = (req, res) =>
  performVendorAction(req, res, "processing", "Order is now being processed");

// ── POST /api/vendor/orders/:id/ship ─────────────────────────────────────
// PROCESSING → SHIPPED
const shipOrder = (req, res) =>
  performVendorAction(req, res, "shipped", "Order marked as shipped");

// ── GET /api/vendor/orders/stats ──────────────────────────────────────────
const getOrderStats = async (req, res) => {
  try {
    const vendorId = getUserId(req);
    if (!vendorId) {
      return res.status(401).json({ success: false, message: "Unauthorized vendor" });
    }

    const vendorMatch = vendorOrderFilter(vendorId);

    const [stats, totalOrders, revenueAgg] = await Promise.all([
      Order.aggregate([
        { $match: vendorMatch },
        { $group: { _id: "$orderStatus", count: { $sum: 1 }, total: { $sum: "$totalAmount" } } },
      ]),
      Order.countDocuments(vendorMatch),
      Order.aggregate([
        { $match: { $and: [vendorMatch, { orderStatus: "delivered" }] } },
        { $group: { _id: null, total: { $sum: "$totalAmount" } } },
      ]),
    ]);

    res.status(200).json({
      success: true,
      data: { stats, totalOrders, totalRevenue: revenueAgg[0]?.total || 0 },
    });
  } catch (e) {
    console.error("getOrderStats:", e);
    res.status(500).json({ success: false, message: "Server error", error: e.message });
  }
};

module.exports = {
  getAllOrdersOfAllUsers,
  getOrderDetailsForVendor,
  acceptOrder,
  processOrder,
  shipOrder,
  getOrderStats,
};
