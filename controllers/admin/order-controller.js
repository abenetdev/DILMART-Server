const mongoose = require("mongoose");
const Order    = require("../../models/Order");
const Store    = require("../../models/Store");
const { releaseEscrowForOrder, rejectEscrowForOrder } = require("../vendor/wallet-controller");

const VALID_STATUSES = [
  "pending", "confirmed", "processing", "shipped", "delivered", "cancelled",
];

// ── Helpers ────────────────────────────────────────────────────────────────

async function getStoreMap(vendorIds) {
  const stores = await Store.find({ ownerId: { $in: vendorIds } })
    .select("ownerId storeName slug logo")
    .lean();
  const map = {};
  stores.forEach((s) => { map[s.ownerId.toString()] = s; });
  return map;
}

const STATUS_PRIORITY = {
  pending: 0, confirmed: 1, processing: 2,
  shipped: 3, delivered: 4, cancelled: 5,
};

/**
 * Derive the overall status for a group of sub-orders.
 * Rule: the "least advanced" non-cancelled status.
 * If all are cancelled → "cancelled".
 */
function deriveGroupStatus(subOrders) {
  const live = subOrders.filter((s) => s.orderStatus !== "cancelled");
  if (!live.length) return "cancelled";
  return live.reduce((min, s) =>
    STATUS_PRIORITY[s.orderStatus] < STATUS_PRIORITY[min] ? s.orderStatus : min,
    live[0].orderStatus
  );
}

/**
 * Given an array of raw DB sub-orders that all share the same orderGroupId,
 * assemble a single "grouped order" object for admin consumption.
 */
function buildGroupedOrder(subOrders, storeMap) {
  const first       = subOrders[0];
  const groupKey    = first.orderGroupId ? first.orderGroupId.toString() : first._id.toString();
  const isMulti     = subOrders.length > 1;
  const totalAmount = subOrders.reduce((s, o) => s + (o.totalAmount || 0), 0);

  // Display order ID:
  //   multi-vendor  → shared parent ID (DM-XXXXX)
  //   single-vendor → vendor's own order ID (ORD-XXXXX)
  const displayOrderId = isMulti
    ? (first.parentOrderId || `ORD-${groupKey.slice(-8).toUpperCase()}`)
    : (first.vendorOrderId  || `ORD-${first._id.toString().slice(-8).toUpperCase()}`);

  const overallStatus   = deriveGroupStatus(subOrders);
  const overallPayment  = subOrders.every((s) => s.paymentStatus === "paid")
    ? "paid"
    : subOrders.some((s) => s.paymentStatus === "failed")  ? "failed"
    : subOrders.some((s) => s.paymentStatus === "refunded") ? "refunded"
    : "pending";

  const escrowReleased = subOrders.every((s) => s.escrowReleased === true);
  const escrowPending  = subOrders.some((s) =>
    overallPayment === "paid" &&
    s.orderStatus === "delivered" &&
    s.deliveryConfirmedByCustomer &&
    !s.escrowReleased &&
    !s.escrowRejected
  );
  const awaitingCustomer = subOrders.some((s) =>
    overallPayment === "paid" &&
    s.orderStatus === "delivered" &&
    !s.deliveryConfirmedByCustomer &&
    !s.escrowReleased
  );

  const mappedSubs = subOrders.map((o) => {
    const vid   = o.vendorId?._id?.toString() || o.vendorId?.toString();
    const store = storeMap[vid] || null;
    return {
      _id:          o._id,
      vendorId:     vid,
      vendorOrderId: o.vendorOrderId || null,
      storeName:    store?.storeName || o.vendorId?.userName || "—",
      storeSlug:    store?.slug      || null,
      storeLogo:    store?.logo      || null,
      orderStatus:  o.orderStatus,
      paymentStatus: o.paymentStatus,
      totalAmount:  o.totalAmount,
      cartItems:    o.cartItems || [],
      shippingInfo: o.shippingInfo || null,
      deliveryConfirmedByCustomer: o.deliveryConfirmedByCustomer || false,
      deliveryConfirmedAt:  o.deliveryConfirmedAt  || null,
      escrowReleased:       o.escrowReleased        || false,
      escrowReleasedAt:     o.escrowReleasedAt       || null,
      escrowRejected:       o.escrowRejected         || false,
      escrowRejectionNote:  o.escrowRejectionNote    || null,
      escrowRejectedAt:     o.escrowRejectedAt       || null,
      commissionRate:       o.commissionRate,
      commissionAmount:     o.commissionAmount,
      vendorAmount:         o.vendorAmount,
      statusHistory:        o.statusHistory || [],
    };
  });

  return {
    // Group identifiers
    _id:           groupKey,          // used as React key + for detail lookup
    orderGroupId:  groupKey,
    parentOrderId: isMulti ? (first.parentOrderId || null) : null,
    displayOrderId,
    isMultiVendor: isMulti,

    // Customer
    customerName:  first.customerName || first.userId?.userName || "Guest",
    customerEmail: first.userId?.email || "",
    userId:        first.userId?._id?.toString() || first.userId?.toString(),

    // Totals & status
    totalAmount,
    orderStatus:  overallStatus,
    paymentStatus: overallPayment,
    paymentMethod: first.paymentMethod || null,
    paymentId:    first.paymentId || null,

    // Dates
    orderDate:       first.orderDate,
    orderUpdateDate: first.orderUpdateDate,

    // Address
    addressInfo: first.addressInfo || null,

    // Escrow summary
    escrowReleased,
    escrowPending,
    awaitingCustomer,

    // All vendor sub-orders
    vendorCount: subOrders.length,
    subOrders:   mappedSubs,
  };
}

// ── GET /api/admin/orders/get ──────────────────────────────────────────────
const getAllOrdersOfAllUsers = async (req, res) => {
  try {
    const { status, paymentStatus, search, escrowPending, awaitingCustomer } = req.query;

    // Pagination — page is 1-indexed, limit defaults to 20.
    // Pagination is applied AFTER grouping because sub-orders must be assembled
    // into checkout groups before we can paginate them meaningfully.
    const page  = Math.max(1, parseInt(req.query.page,  10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const skip  = (page - 1) * limit;

    // Build base query — filters apply at the sub-order level
    const query = {};
    if (status && status !== "all")        query.orderStatus  = status;
    if (paymentStatus && paymentStatus !== "all") query.paymentStatus = paymentStatus;

    if (escrowPending === "true") {
      query.paymentStatus = "paid";
      query.orderStatus   = "delivered";
      query.deliveryConfirmedByCustomer = true;
      query.escrowReleased = { $ne: true };
      query.escrowRejected = { $ne: true };
    }

    if (awaitingCustomer === "true") {
      query.paymentStatus = "paid";
      query.orderStatus   = "delivered";
      query.deliveryConfirmedByCustomer = { $ne: true };
      query.escrowReleased = { $ne: true };
    }

    const rawOrders = await Order.find(query)
      .populate("userId", "userName email")
      .populate("vendorId", "userName email")
      .sort({ orderDate: -1 })
      .lean();

    // ── Group sub-orders by orderGroupId ────────────────────────────────────
    const groupMap = new Map();
    for (const o of rawOrders) {
      const key = o.orderGroupId ? o.orderGroupId.toString() : o._id.toString();
      if (!groupMap.has(key)) groupMap.set(key, []);
      groupMap.get(key).push(o);
    }

    // ── Build store map for all vendors in the result ──────────────────────
    const allVendorIds = rawOrders.map((o) => o.vendorId?._id || o.vendorId).filter(Boolean);
    const storeMap     = await getStoreMap(allVendorIds);

    // ── Assemble grouped order objects ─────────────────────────────────────
    let groups = Array.from(groupMap.values()).map((subs) => buildGroupedOrder(subs, storeMap));

    // ── In-memory search across grouped fields ─────────────────────────────
    const s = (search || "").trim().toLowerCase();
    if (s) {
      groups = groups.filter((g) => {
        return (
          g.displayOrderId.toLowerCase().includes(s)                    ||
          (g.parentOrderId || "").toLowerCase().includes(s)             ||
          g.orderGroupId.toLowerCase().includes(s)                      ||
          g.customerName.toLowerCase().includes(s)                      ||
          g.customerEmail.toLowerCase().includes(s)                     ||
          g.subOrders.some((sub) =>
            (sub.vendorOrderId || "").toLowerCase().includes(s)         ||
            (sub.storeName     || "").toLowerCase().includes(s)         ||
            sub.cartItems.some((item) =>
              (item.title || "").toLowerCase().includes(s)
            )
          )
        );
      });
    }

    // Sort by most recent order date
    groups.sort((a, b) => new Date(b.orderDate) - new Date(a.orderDate));

    // Paginate the fully assembled + filtered + sorted groups in memory
    const totalCount  = groups.length;
    const paged       = groups.slice(skip, skip + limit);
    const hasNextPage = skip + paged.length < totalCount;

    res.status(200).json({
      success: true,
      data:        paged,
      count:       paged.length,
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

// ── GET /api/admin/orders/details/:id ─────────────────────────────────────
// :id can be an orderGroupId (ObjectId string) OR a single sub-order _id.
// Always returns the full grouped order.
const getOrderDetailsForAdmin = async (req, res) => {
  try {
    const { id } = req.params;

    let subOrders = [];

    // Try as orderGroupId first
    if (mongoose.Types.ObjectId.isValid(id)) {
      subOrders = await Order.find({ orderGroupId: id })
        .populate("userId", "userName email")
        .populate("vendorId", "userName email")
        .sort({ createdAt: 1 })
        .lean();
    }

    // Fallback: try as single sub-order _id
    if (!subOrders.length) {
      const single = await Order.findById(id)
        .populate("userId", "userName email")
        .populate("vendorId", "userName email")
        .lean();

      if (!single) {
        return res.status(404).json({ success: false, message: "Order not found" });
      }

      if (single.orderGroupId) {
        subOrders = await Order.find({ orderGroupId: single.orderGroupId })
          .populate("userId", "userName email")
          .populate("vendorId", "userName email")
          .sort({ createdAt: 1 })
          .lean();
      } else {
        subOrders = [single];
      }
    }

    if (!subOrders.length) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    const allVendorIds = subOrders.map((o) => o.vendorId?._id || o.vendorId).filter(Boolean);
    const storeMap     = await getStoreMap(allVendorIds);
    const grouped      = buildGroupedOrder(subOrders, storeMap);

    res.status(200).json({ success: true, data: grouped });
  } catch (e) {
    console.error("getOrderDetailsForAdmin:", e);
    res.status(500).json({ success: false, message: "Server error", error: e.message });
  }
};

// ── Helpers: fetch and return the grouped order after a mutation ──────────
async function refetchGrouped(subOrderId) {
  const order = await Order.findById(subOrderId)
    .populate("userId", "userName email")
    .populate("vendorId", "userName email")
    .lean();
  if (!order) return null;

  let subOrders = [];
  if (order.orderGroupId) {
    subOrders = await Order.find({ orderGroupId: order.orderGroupId })
      .populate("userId", "userName email")
      .populate("vendorId", "userName email")
      .sort({ createdAt: 1 })
      .lean();
  } else {
    subOrders = [order];
  }

  const allVendorIds = subOrders.map((o) => o.vendorId?._id || o.vendorId).filter(Boolean);
  const storeMap     = await getStoreMap(allVendorIds);
  return buildGroupedOrder(subOrders, storeMap);
}

// ── PUT /api/admin/orders/update/:id ──────────────────────────────────────
// :id is the sub-order _id (vendor-level status update)
const updateOrderStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { orderStatus } = req.body;

    if (!VALID_STATUSES.includes(orderStatus)) {
      return res.status(400).json({
        success: false,
        message: `Invalid status. Must be one of: ${VALID_STATUSES.join(", ")}`,
      });
    }

    const existing = await Order.findById(id);
    if (!existing) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    existing.orderStatus     = orderStatus;
    existing.orderUpdateDate = new Date();
    await existing.save();

    const grouped = await refetchGrouped(id);

    res.status(200).json({
      success: true,
      message: "Order status updated successfully",
      data: grouped,
    });
  } catch (e) {
    console.error("updateOrderStatus:", e);
    res.status(500).json({ success: false, message: "Server error", error: e.message });
  }
};

// ── POST /api/admin/orders/release-escrow/:id ─────────────────────────────
// :id is the sub-order _id
const confirmEscrowRelease = async (req, res) => {
  try {
    const { id }    = req.params;
    const adminId   = req.user.id;

    const order = await Order.findById(id);
    if (!order) return res.status(404).json({ success: false, message: "Order not found" });

    if (order.paymentStatus !== "paid")
      return res.status(400).json({ success: false, message: "Cannot release escrow — payment is not completed" });
    if (order.orderStatus !== "delivered")
      return res.status(400).json({ success: false, message: "Vendor must mark the order as delivered before funds can be released" });
    if (!order.deliveryConfirmedByCustomer)
      return res.status(400).json({ success: false, message: "Customer must confirm delivery before funds can be released" });
    if (order.escrowReleased)
      return res.status(400).json({ success: false, message: "Escrow for this order has already been released" });
    if (order.escrowRejected)
      return res.status(400).json({ success: false, message: "Escrow release was already rejected for this order" });

    const result = await releaseEscrowForOrder(order);
    if (!result.success) {
      return res.status(400).json({ success: false, message: result.error || result.reason || "Failed to release escrow" });
    }

    order.escrowReleased   = true;
    order.escrowReleasedAt = new Date();
    order.escrowReleasedBy = adminId;
    await order.save();

    const grouped = await refetchGrouped(id);

    res.status(200).json({
      success: true,
      message: "Delivery confirmed — vendor funds released to available balance",
      data: grouped,
    });
  } catch (e) {
    console.error("confirmEscrowRelease:", e);
    res.status(500).json({ success: false, message: "Server error", error: e.message });
  }
};

// ── POST /api/admin/orders/reject-escrow/:id ──────────────────────────────
// :id is the sub-order _id
const rejectEscrowRelease = async (req, res) => {
  try {
    const { id }       = req.params;
    const { adminNote } = req.body;
    const adminId      = req.user.id;

    if (!adminNote?.trim())
      return res.status(400).json({ success: false, message: "Please provide a reason for rejection" });

    const order = await Order.findById(id);
    if (!order) return res.status(404).json({ success: false, message: "Order not found" });

    if (order.paymentStatus !== "paid")
      return res.status(400).json({ success: false, message: "Cannot reject escrow — payment is not completed" });
    if (order.escrowReleased)
      return res.status(400).json({ success: false, message: "Funds have already been released to the vendor" });
    if (order.escrowRejected)
      return res.status(400).json({ success: false, message: "Escrow release was already rejected for this order" });

    const result = await rejectEscrowForOrder(order, adminNote.trim());
    if (!result.success) {
      return res.status(400).json({ success: false, message: result.error || "Failed to reject escrow release" });
    }

    order.escrowRejected      = true;
    order.escrowRejectionNote = adminNote.trim();
    order.escrowRejectedAt    = new Date();
    order.escrowRejectedBy    = adminId;
    await order.save();

    const grouped = await refetchGrouped(id);

    res.status(200).json({
      success: true,
      message: "Escrow release rejected — vendor has been notified with your note",
      data: grouped,
    });
  } catch (e) {
    console.error("rejectEscrowRelease:", e);
    res.status(500).json({ success: false, message: "Server error", error: e.message });
  }
};

module.exports = {
  getAllOrdersOfAllUsers,
  getOrderDetailsForAdmin,
  updateOrderStatus,
  confirmEscrowRelease,
  rejectEscrowRelease,
};
