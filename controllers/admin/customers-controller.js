const mongoose = require("mongoose");
const bcrypt    = require("bcryptjs");
const User      = require("../../models/User");
const Order     = require("../../models/Order");
const Address   = require("../../models/Address");
const ProductReview = require("../../models/Review");
const Wishlist  = require("../../models/Wishlist");
const Product   = require("../../models/Product");

// ── Helpers ────────────────────────────────────────────────────────────────
function toOid(id) {
  if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
  return new mongoose.Types.ObjectId(id);
}

const startOf = (unit) => {
  const d = new Date();
  if (unit === "day")   { d.setHours(0,0,0,0); return d; }
  if (unit === "month") { d.setDate(1); d.setHours(0,0,0,0); return d; }
  return d;
};

// ── GET /api/admin/customers ───────────────────────────────────────────────
const getAllCustomers = async (req, res) => {
  try {
    const {
      search    = "",
      status    = "all",       // active | suspended | deleted | all
      verified  = "all",       // verified | unverified | all
      activity  = "all",       // with-orders | without-orders | new | all
      sort      = "newest",    // newest | oldest | most-spent | least-spent | most-orders | least-orders
      page      = 1,
      limit     = 20,
    } = req.query;

    const pageNum  = Math.max(1, parseInt(page, 10)  || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
    const skip     = (pageNum - 1) * limitNum;

    // ── Base query: only customers ─────────────────────────────────────────
    const query = { role: "user" };

    // Search
    if (search.trim()) {
      const re = new RegExp(search.trim(), "i");
      query.$or = [{ userName: re }, { email: re }];
    }

    // Account status filter
    if (status !== "all") {
      if (status === "suspended") query.accountStatus = "deactivated";
      else if (status === "deleted") query.accountStatus = "deleted";
      else query.accountStatus = "active";
    }

    // Verification filter
    if (verified === "verified")   query.isEmailVerified = true;
    if (verified === "unverified") query.isEmailVerified = false;

    // Sort map for DB-level sorting (used when activity filter is "all")
    const dbSortMap = {
      newest: { createdAt: -1 },
      oldest: { createdAt:  1 },
    };
    const dbSort = dbSortMap[sort] || { createdAt: -1 };

    // ── Activity filters require order-count enrichment before we can filter ─
    // For those cases we fetch all matching users, enrich, filter, sort, then
    // slice in memory. For the common "all" case we push skip/limit to MongoDB.
    const needsEnrichmentFilter = ["with-orders", "without-orders", "most-spent",
      "least-spent", "most-orders", "least-orders"].includes(activity) ||
      ["most-spent", "least-spent", "most-orders", "least-orders"].includes(sort);

    let users;
    let filteredTotal;

    if (needsEnrichmentFilter || activity !== "all") {
      // Fetch all matching users (no skip/limit yet) then enrich + filter
      users = await User.find(query)
        .select("-password -otp -otpExpiresAt")
        .sort(dbSort)
        .lean();
    } else {
      // Fast path: DB-level pagination for the common case
      filteredTotal = await User.countDocuments(query);
      users = await User.find(query)
        .select("-password -otp -otpExpiresAt")
        .sort(dbSort)
        .skip(skip)
        .limit(limitNum)
        .lean();
    }

    const userIds    = users.map((u) => u._id);
    const userIdStrs = users.map((u) => u._id.toString());

    // Aggregate order stats per user (only for the fetched batch)
    const orderAgg = await Order.aggregate([
      { $match: { userId: { $in: userIds } } },
      { $group: {
        _id:          "$userId",
        totalOrders:  { $sum: 1 },
        totalSpent:   { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$totalAmount", 0] } },
        lastOrderDate:{ $max: "$orderDate" },
      }},
    ]);

    const orderMap = {};
    orderAgg.forEach((o) => { orderMap[o._id.toString()] = o; });

    // Get phone numbers from first address per user (batch)
    const addresses = await Address.find({ userId: { $in: userIdStrs } })
      .sort({ createdAt: 1 })
      .lean();
    const phoneMap = {};
    addresses.forEach((a) => {
      if (!phoneMap[a.userId] && a.phone) phoneMap[a.userId] = a.phone;
    });

    // Enrich users
    let rows = users.map((u) => {
      const id    = u._id.toString();
      const stats = orderMap[id] || { totalOrders: 0, totalSpent: 0, lastOrderDate: null };
      return {
        _id:          id,
        userName:     u.userName,
        email:        u.email,
        phone:        phoneMap[id] || "",
        accountStatus: u.accountStatus || "active",
        isEmailVerified: u.isEmailVerified || false,
        createdAt:    u.createdAt,
        totalOrders:  stats.totalOrders,
        totalSpent:   stats.totalSpent,
        lastOrderDate: stats.lastOrderDate,
      };
    });

    // Activity filter (applied after enrichment)
    if (activity === "with-orders")    rows = rows.filter((r) => r.totalOrders > 0);
    if (activity === "without-orders") rows = rows.filter((r) => r.totalOrders === 0);
    if (activity === "new") {
      const monthAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      rows = rows.filter((r) => new Date(r.createdAt) >= monthAgo);
    }

    // Sort (for enrichment-dependent sorts)
    const sortFns = {
      newest:        (a, b) => new Date(b.createdAt) - new Date(a.createdAt),
      oldest:        (a, b) => new Date(a.createdAt) - new Date(b.createdAt),
      "most-spent":  (a, b) => b.totalSpent - a.totalSpent,
      "least-spent": (a, b) => a.totalSpent - b.totalSpent,
      "most-orders": (a, b) => b.totalOrders - a.totalOrders,
      "least-orders":(a, b) => a.totalOrders - b.totalOrders,
    };
    if (needsEnrichmentFilter || activity !== "all") {
      if (sortFns[sort]) rows.sort(sortFns[sort]);
      filteredTotal = rows.length;
      rows = rows.slice(skip, skip + limitNum);
    }

    const hasNextPage = skip + rows.length < filteredTotal;

    // ── Summary stats ──────────────────────────────────────────────────────
    const [totalCustomers, todayCount, monthCount, verifiedCount] = await Promise.all([
      User.countDocuments({ role: "user" }),
      User.countDocuments({ role: "user", createdAt: { $gte: startOf("day") } }),
      User.countDocuments({ role: "user", createdAt: { $gte: startOf("month") } }),
      User.countDocuments({ role: "user", isEmailVerified: true }),
    ]);

    const revenueAgg = await Order.aggregate([
      { $match: { paymentStatus: "paid" } },
      { $group: { _id: null, total: { $sum: "$totalAmount" } } },
    ]);
    const totalRevenue    = revenueAgg[0]?.total || 0;
    const withOrdersCount = Object.keys(orderMap).length;

    res.status(200).json({
      success: true,
      data: rows,
      totalCount: filteredTotal,
      page:  pageNum,
      limit: limitNum,
      hasNextPage,
      stats: {
        totalCustomers,
        todayCount,
        monthCount,
        verifiedCount,
        withOrdersCount,
        totalRevenue,
      },
    });
  } catch (e) {
    console.error("getAllCustomers:", e);
    res.status(500).json({ success: false, message: "Server error", error: e.message });
  }
};

// ── GET /api/admin/customers/:id ───────────────────────────────────────────
const getCustomerById = async (req, res) => {
  try {
    const { id } = req.params;
    const oid    = toOid(id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid customer ID" });

    const user = await User.findOne({ _id: oid, role: "user" })
      .select("-password -otp -otpExpiresAt")
      .lean();
    if (!user) return res.status(404).json({ success: false, message: "Customer not found" });

    const idStr = user._id.toString();

    // Orders
    const orders = await Order.find({ userId: oid })
      .sort({ orderDate: -1 })
      .lean();

    // Count how many sub-orders share each orderGroupId
    // → groups with >1 sub-order are multi-vendor checkouts
    const groupCountMap = {};
    orders.forEach((o) => {
      if (o.orderGroupId) {
        const key = o.orderGroupId.toString();
        groupCountMap[key] = (groupCountMap[key] || 0) + 1;
      }
    });

    const totalOrders = orders.length;
    const paidOrders  = orders.filter((o) => o.paymentStatus === "paid");
    const totalSpent  = paidOrders.reduce((s, o) => s + (o.totalAmount || 0), 0);
    const avgOrder    = paidOrders.length ? totalSpent / paidOrders.length : 0;
    const cancelled   = orders.filter((o) => o.orderStatus === "cancelled").length;

    // Addresses
    const addresses = await Address.find({ userId: idStr }).sort({ createdAt: -1 }).lean();

    // Reviews
    const reviews = await ProductReview.find({ userId: idStr })
      .sort({ createdAt: -1 })
      .lean();

    // Enrich reviews with product name
    const productIds = [...new Set(reviews.map((r) => r.productId).filter(Boolean))];
    const products   = await Product.find({
      _id: { $in: productIds.map((p) => toOid(p)).filter(Boolean) },
    }).select("name title images").lean();
    const productMap = {};
    products.forEach((p) => { productMap[p._id.toString()] = p; });

    const enrichedReviews = reviews.map((r) => {
      const prod = productMap[r.productId] || null;
      return {
        ...r,
        productName:  prod ? (prod.name || prod.title) : "Unknown Product",
        productImage: prod ? (prod.images?.[0] || "") : "",
      };
    });

    // Wishlist
    const wishlist = await Wishlist.findOne({ userId: oid })
      .populate("items.productId", "name title images price salePrice")
      .lean();

    // Build activity timeline
    const timeline = [];
    timeline.push({ event: "Account Registered", date: user.createdAt, type: "account" });
    if (user.isEmailVerified) timeline.push({ event: "Email Verified", date: user.updatedAt, type: "verify" });
    if (paidOrders.length > 0) {
      const sorted = [...paidOrders].sort((a, b) => new Date(a.orderDate) - new Date(b.orderDate));
      const firstOrder = sorted[0];
      const lastOrder  = sorted[sorted.length - 1];

      const resolveId = (o) => {
        const key = o.orderGroupId?.toString();
        const isMulti = key && (groupCountMap[key] || 0) > 1;
        return isMulti
          ? (o.parentOrderId  || "ORD-" + o._id.toString().slice(-8).toUpperCase())
          : (o.vendorOrderId  || "ORD-" + o._id.toString().slice(-8).toUpperCase());
      };

      timeline.push({ event: "First Order Placed", date: firstOrder.orderDate, type: "order",
        meta: `Order ${resolveId(firstOrder)} — ETB ${firstOrder.totalAmount}` });
      if (paidOrders.length > 1) {
        timeline.push({ event: "Latest Order", date: lastOrder.orderDate, type: "order",
          meta: `Order ${resolveId(lastOrder)} — ETB ${lastOrder.totalAmount}` });
      }
    }
    if (reviews.length > 0) {
      timeline.push({ event: `Submitted ${reviews.length} Review${reviews.length > 1 ? "s" : ""}`,
        date: reviews[0].createdAt, type: "review" });
    }
    timeline.sort((a, b) => new Date(b.date) - new Date(a.date));

    res.status(200).json({
      success: true,
      data: {
        profile: {
          _id:            idStr,
          userName:       user.userName,
          email:          user.email,
          accountStatus:  user.accountStatus || "active",
          isEmailVerified: user.isEmailVerified || false,
          createdAt:      user.createdAt,
          updatedAt:      user.updatedAt,
        },
        stats: {
          totalOrders,
          totalSpent,
          avgOrder,
          cancelled,
          paidCount: paidOrders.length,
        },
        orders: orders.map((o) => {
          const groupKey     = o.orderGroupId?.toString();
          const isMultiVendor = groupKey && (groupCountMap[groupKey] || 0) > 1;
          const displayId    = isMultiVendor
            ? (o.parentOrderId  || ("ORD-" + o._id.toString().slice(-8).toUpperCase()))
            : (o.vendorOrderId  || ("ORD-" + o._id.toString().slice(-8).toUpperCase()));
          return {
            _id:           o._id,
            orderId:       displayId,
            orderDate:     o.orderDate,
            totalAmount:   o.totalAmount,
            paymentStatus: o.paymentStatus,
            orderStatus:   o.orderStatus,
            vendorId:      o.vendorId,
            itemCount:     o.cartItems?.length || 0,
          };
        }),
        addresses,
        reviews: enrichedReviews,
        wishlist: wishlist?.items?.map((item) => {
          const p = item.productId;
          return {
            _id:      item._id,
            addedAt:  item.addedAt,
            productId: typeof p === "object" ? p._id : p,
            name:     typeof p === "object" ? (p.name || p.title) : "",
            image:    typeof p === "object" ? (p.images?.[0] || "") : "",
            price:    typeof p === "object" ? p.price : 0,
          };
        }) || [],
        timeline,
      },
    });
  } catch (e) {
    console.error("getCustomerById:", e);
    res.status(500).json({ success: false, message: "Server error", error: e.message });
  }
};

// ── PATCH /api/admin/customers/:id ─────────────────────────────────────────
const updateCustomer = async (req, res) => {
  try {
    const { id }  = req.params;
    const oid     = toOid(id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid ID" });

    const { userName, email } = req.body;

    const customer = await User.findOne({ _id: oid, role: "user" });
    if (!customer) return res.status(404).json({ success: false, message: "Customer not found" });

    if (userName?.trim()) customer.userName = userName.trim();
    if (email?.trim())    customer.email    = email.trim().toLowerCase();

    await customer.save();
    res.status(200).json({ success: true, message: "Customer updated", data: { userName: customer.userName, email: customer.email } });
  } catch (e) {
    console.error("updateCustomer:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── PATCH /api/admin/customers/:id/suspend ─────────────────────────────────
const suspendCustomer = async (req, res) => {
  try {
    const { id } = req.params;
    const oid    = toOid(id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid ID" });

    const customer = await User.findOne({ _id: oid, role: "user" });
    if (!customer) return res.status(404).json({ success: false, message: "Customer not found" });

    customer.accountStatus = "deactivated";
    customer.tokenVersion  = (customer.tokenVersion ?? 0) + 1; // invalidate active sessions
    await customer.save();

    res.status(200).json({ success: true, message: "Customer account suspended." });
  } catch (e) {
    console.error("suspendCustomer:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── PATCH /api/admin/customers/:id/activate ────────────────────────────────
const activateCustomer = async (req, res) => {
  try {
    const { id } = req.params;
    const oid    = toOid(id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid ID" });

    const customer = await User.findOne({ _id: oid, role: "user" });
    if (!customer) return res.status(404).json({ success: false, message: "Customer not found" });

    customer.accountStatus = "active";
    await customer.save();

    res.status(200).json({ success: true, message: "Customer account reactivated." });
  } catch (e) {
    console.error("activateCustomer:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── PATCH /api/admin/customers/:id/reset-password ──────────────────────────
const resetCustomerPassword = async (req, res) => {
  try {
    const { id }          = req.params;
    const { newPassword } = req.body;
    const oid             = toOid(id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid ID" });

    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({ success: false, message: "Password must be at least 6 characters" });
    }

    const customer = await User.findOne({ _id: oid, role: "user" });
    if (!customer) return res.status(404).json({ success: false, message: "Customer not found" });

    customer.password           = await bcrypt.hash(newPassword, 12);
    customer.mustChangePassword = true;
    await customer.save();

    res.status(200).json({ success: true, message: "Password reset successfully." });
  } catch (e) {
    console.error("resetCustomerPassword:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── POST /api/admin/customers/:id/force-logout ─────────────────────────────
// Increments tokenVersion so any JWT issued before this moment is rejected
// by userMiddleware on the next request — effectively ending the session.
const forceLogout = async (req, res) => {
  try {
    const { id } = req.params;
    const oid    = toOid(id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid ID" });

    const customer = await User.findOne({ _id: oid, role: "user" });
    if (!customer) return res.status(404).json({ success: false, message: "Customer not found" });

    customer.tokenVersion  = (customer.tokenVersion ?? 0) + 1;
    customer.otp           = null;
    customer.otpExpiresAt  = null;
    await customer.save();

    res.status(200).json({ success: true, message: "Customer has been logged out of all active sessions." });
  } catch (e) {
    console.error("forceLogout:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── DELETE /api/admin/customers/:id ────────────────────────────────────────
const deleteCustomer = async (req, res) => {
  try {
    const { id } = req.params;
    const oid    = toOid(id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid ID" });

    const customer = await User.findOne({ _id: oid, role: "user" });
    if (!customer) return res.status(404).json({ success: false, message: "Customer not found" });

    // Soft delete: mark as deleted, anonymize PII
    customer.accountStatus = "deleted";
    customer.email         = `deleted_${oid}_${Date.now()}@removed.local`;
    customer.userName      = `Deleted User ${oid.toString().slice(-6)}`;
    customer.password      = await bcrypt.hash(Math.random().toString(36), 12);
    customer.otp           = null;
    customer.otpExpiresAt  = null;
    await customer.save();

    res.status(200).json({ success: true, message: "Customer account soft-deleted." });
  } catch (e) {
    console.error("deleteCustomer:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── DELETE /api/admin/customers/:customerId/reviews/:reviewId ─────────────
const deleteReview = async (req, res) => {
  try {
    const { reviewId } = req.params;
    const review = await ProductReview.findByIdAndDelete(reviewId);
    if (!review) return res.status(404).json({ success: false, message: "Review not found" });
    res.status(200).json({ success: true, message: "Review deleted." });
  } catch (e) {
    console.error("deleteReview:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

module.exports = {
  getAllCustomers,
  getCustomerById,
  updateCustomer,
  suspendCustomer,
  activateCustomer,
  resetCustomerPassword,
  forceLogout,
  deleteCustomer,
  deleteReview,
};
