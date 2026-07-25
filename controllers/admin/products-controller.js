const mongoose = require("mongoose");
const Product = require("../../models/Product");
const User = require("../../models/User");
const Store = require("../../models/Store");
const Order = require("../../models/Order");
const Review = require("../../models/Review");
const ProductAuditLog = require("../../models/ProductAuditLog");

// ── Helpers ────────────────────────────────────────────────────────────────
function toOid(id) {
  if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
  return new mongoose.Types.ObjectId(id);
}

// Build vendor/store lookup maps.
// NOTE: Product.storeId stores the vendor's User _id (not the Store _id).
// So we look up stores by ownerId, not by _id.
async function buildVendorMaps(storeIds) {
  const validIds = storeIds.filter(Boolean);

  // storeId on Product = vendor's User _id → look up Store by ownerId
  const stores = await Store.find({ ownerId: { $in: validIds } })
    .select("ownerId storeName slug status")
    .lean();

  // Key the store map by ownerId (which is what product.storeId holds)
  const storeMap = {};
  stores.forEach((s) => { storeMap[s.ownerId.toString()] = s; });

  const ownerIds = stores.map((s) => s.ownerId).filter(Boolean);
  const vendors = await User.find({ _id: { $in: ownerIds } })
    .select("userName email accountStatus")
    .lean();
  const vendorMap = {};
  vendors.forEach((v) => { vendorMap[v._id.toString()] = v; });

  return { storeMap, vendorMap };
}

// Enrich a product with vendor/store data.
// product.storeId = vendor's User _id (see vendor products-controller.js: storeId: vendorId)
// storeMap is keyed by ownerId (= vendor User _id) after the buildVendorMaps fix above.
function enrichProduct(product, storeMap, vendorMap) {
  const ownerKey = product.storeId?.toString();
  const store  = storeMap[ownerKey] || null;
  const vendor = vendorMap[ownerKey] || null;   // vendorMap is also keyed by User _id
  return {
    ...product,
    storeName:      store?.storeName  || "Unknown Store",
    storeSlug:      store?.slug       || "",
    vendorName:     vendor?.userName  || "Unknown Vendor",
    vendorEmail:    vendor?.email     || "",
    vendorId:       ownerKey          || null,
    vendorStatus:   vendor?.accountStatus || "unknown",
    effectiveStatus: product.isDeleted
      ? "DELETED"
      : product.adminStatus === "unpublished"
        ? "UNPUBLISHED"
        : "PUBLISHED",
  };
}

// Log admin action
async function logAction({ adminId, adminName, productId, action, reason, previousValues = {}, newValues = {} }) {
  try {
    await ProductAuditLog.create({
      productId, adminId, adminName, action, reason, previousValues, newValues,
    });
  } catch (err) {
    console.error("ProductAuditLog write failed:", err.message);
  }
}

// ── GET /api/admin/products ─────────────────────────────────────────────────
// Supports: search, status, category, vendorId, minPrice, maxPrice, dateFrom, dateTo, sort, page, limit
const getAllProducts = async (req, res) => {
  try {
    const {
      search = "",
      status = "all",       // published | unpublished | deleted | out-of-stock | low-stock
      category = "",
      vendorId = "",
      minPrice = "",
      maxPrice = "",
      dateFrom = "",
      dateTo = "",
      sort = "newest",
      page = 1,
      limit = 20,
    } = req.query;

    const query = {};

    // Status filter
    if (status === "published")   { query.adminStatus = "published"; query.isDeleted = { $ne: true }; }
    else if (status === "unpublished") { query.adminStatus = "unpublished"; query.isDeleted = { $ne: true }; }
    else if (status === "deleted")     { query.isDeleted = true; }
    else if (status === "out-of-stock"){ query.stock = 0; query.isDeleted = { $ne: true }; }
    else if (status === "low-stock")   { query.stock = { $gt: 0, $lte: 5 }; query.isDeleted = { $ne: true }; }
    else { /* all — no filter */ }

    // Category filter
    if (category.trim()) query.category = category.trim();

    // Price range
    if (minPrice) query.price = { ...(query.price || {}), $gte: parseFloat(minPrice) };
    if (maxPrice) query.price = { ...(query.price || {}), $lte: parseFloat(maxPrice) };

    // Date range
    if (dateFrom || dateTo) {
      query.createdAt = {};
      if (dateFrom) query.createdAt.$gte = new Date(dateFrom);
      if (dateTo)   query.createdAt.$lte = new Date(new Date(dateTo).setHours(23, 59, 59, 999));
    }

    // Vendor filter: product.storeId = vendor's User _id, so filter directly on storeId
    if (vendorId.trim()) {
      const oid = toOid(vendorId);
      query.storeId = oid || new mongoose.Types.ObjectId(); // no match if invalid
    }

    // Sort map
    const sortMap = {
      newest:       { createdAt: -1 },
      oldest:       { createdAt:  1 },
      "best-selling": { salesCount: -1 },
      "highest-price": { price: -1 },
      "lowest-price":  { price:  1 },
      "highest-rated": { averageReview: -1 },
      "lowest-stock":  { stock: 1 },
    };
    const sortObj = sortMap[sort] || { createdAt: -1 };

    const skip  = (parseInt(page) - 1) * parseInt(limit);

    // Text search handled separately (MongoDB text index)
    let products;
    let total;

    if (search.trim()) {
      const raw = search.trim();
      // Strip leading # if user typed the SKU prefix (e.g. "#A3F2C1B9" → "A3F2C1B9")
      const skuRaw = raw.startsWith("#") ? raw.slice(1) : raw;
      const isSKU  = /^[a-f0-9]{8}$/i.test(skuRaw);

      const searchRe = new RegExp(raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");

      // Find stores matching vendor name / store name
      const vendorUsers = await User.find({ userName: searchRe }).select("_id").lean();
      const vendorUserIds = vendorUsers.map((v) => v._id);
      const matchingStores = await Store.find({
        $or: [
          { storeName: searchRe },
          { ownerId: { $in: vendorUserIds } },
        ],
      }).select("_id").lean();
      const matchingStoreIds = matchingStores.map((s) => s._id);

      if (isSKU) {
        // SKU search: fetch all matching status/filter products, then filter in-memory
        // by last 8 chars of _id (MongoDB can't regex-match ObjectId directly)
        const skuUpper = skuRaw.toUpperCase();
        const allFiltered = await Product.find(query).sort(sortObj).lean();
        const skuMatched = allFiltered.filter(
          (p) => p._id.toString().slice(-8).toUpperCase() === skuUpper
        );
        total    = skuMatched.length;
        products = skuMatched.slice(skip, skip + parseInt(limit));
      } else {
        const searchQuery = {
          ...query,
          $or: [
            { name: searchRe },
            { title: searchRe },
            ...(matchingStoreIds.length ? [{ storeId: { $in: matchingStoreIds } }] : []),
          ],
        };

        total    = await Product.countDocuments(searchQuery);
        products = await Product.find(searchQuery)
          .sort(sortObj)
          .skip(skip)
          .limit(parseInt(limit))
          .lean();
      }
    } else {
      total    = await Product.countDocuments(query);
      products = await Product.find(query)
        .sort(sortObj)
        .skip(skip)
        .limit(parseInt(limit))
        .lean();
    }

    const storeIds = [...new Set(products.map((p) => p.storeId).filter(Boolean))];
    const { storeMap, vendorMap } = await buildVendorMaps(storeIds);
    const rows = products.map((p) => enrichProduct(p, storeMap, vendorMap));

    res.status(200).json({
      success: true,
      data: rows,
      pagination: {
        total,
        page:  parseInt(page),
        limit: parseInt(limit),
        pages: Math.ceil(total / parseInt(limit)),
      },
    });
  } catch (e) {
    console.error("admin getAllProducts:", e);
    res.status(500).json({ success: false, message: "Server error", error: e.message });
  }
};

// ── GET /api/admin/products/stats ──────────────────────────────────────────
const getProductStats = async (req, res) => {
  try {
    const [total, published, unpublished, deleted, outOfStock, lowStock] = await Promise.all([
      Product.countDocuments({}),
      Product.countDocuments({ adminStatus: "published", isDeleted: { $ne: true } }),
      Product.countDocuments({ adminStatus: "unpublished", isDeleted: { $ne: true } }),
      Product.countDocuments({ isDeleted: true }),
      Product.countDocuments({ stock: 0, isDeleted: { $ne: true } }),
      Product.countDocuments({ stock: { $gt: 0, $lte: 5 }, isDeleted: { $ne: true } }),
    ]);
    res.status(200).json({
      success: true,
      data: { total, published, unpublished, deleted, outOfStock, lowStock },
    });
  } catch (e) {
    console.error("admin getProductStats:", e);
    res.status(500).json({ success: false, message: "Server error", error: e.message });
  }
};

// ── GET /api/admin/products/:id ────────────────────────────────────────────
const getProductById = async (req, res) => {
  try {
    const { id } = req.params;
    const oid = toOid(id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid product ID" });

    const product = await Product.findById(oid).lean();
    if (!product) return res.status(404).json({ success: false, message: "Product not found" });

    const { storeMap, vendorMap } = await buildVendorMaps([product.storeId]);
    const enriched = enrichProduct(product, storeMap, vendorMap);

    // Orders for this product
    const orders = await Order.aggregate([
      { $unwind: "$cartItems" },
      { $match: { "cartItems.productId": oid } },
      { $group: {
        _id: null,
        totalOrders: { $sum: 1 },
        totalRevenue: { $sum: { $multiply: ["$cartItems.price", "$cartItems.quantity"] } },
      }},
    ]);
    const orderStats = orders[0] || { totalOrders: 0, totalRevenue: 0 };

    // Reviews for this product
    const reviews = await Review.find({ productId: id })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();

    // Audit log for this product
    const auditLogs = await ProductAuditLog.find({ productId: oid })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();

    res.status(200).json({
      success: true,
      data: {
        ...enriched,
        performance: {
          totalOrders:  orderStats.totalOrders,
          totalRevenue: orderStats.totalRevenue,
          rating:       product.averageReview || 0,
          reviewCount:  reviews.length,
          viewCount:    product.viewCount || 0,
        },
        reviews,
        auditLogs,
      },
    });
  } catch (e) {
    console.error("admin getProductById:", e);
    res.status(500).json({ success: false, message: "Server error", error: e.message });
  }
};

// ── PATCH /api/admin/products/:id ─────────────────────────────────────────
// Admin can edit: adminCategory, adminBrand, adminTags
const editProduct = async (req, res) => {
  try {
    const { id } = req.params;
    const { adminCategory, adminBrand, adminTags } = req.body;
    const adminId = req.user.id;

    const oid = toOid(id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid product ID" });

    const product = await Product.findById(oid);
    if (!product) return res.status(404).json({ success: false, message: "Product not found" });

    const prev = { adminCategory: product.adminCategory, adminBrand: product.adminBrand, adminTags: product.adminTags };
    const changes = [];

    if (adminCategory !== undefined && adminCategory !== product.adminCategory) {
      product.adminCategory = adminCategory.trim();
      changes.push("EDIT_CATEGORY");
    }
    if (adminBrand !== undefined && adminBrand !== product.adminBrand) {
      product.adminBrand = adminBrand.trim();
      changes.push("EDIT_BRAND");
    }
    if (adminTags !== undefined) {
      product.adminTags = Array.isArray(adminTags) ? adminTags : [];
      changes.push("EDIT_TAGS");
    }

    if (!changes.length) {
      return res.status(400).json({ success: false, message: "No changes provided" });
    }

    await product.save();

    const admin = await User.findById(adminId).select("userName").lean();
    for (const action of changes) {
      await logAction({ adminId, adminName: admin?.userName || "Admin", productId: oid, action, previousValues: prev, newValues: { adminCategory: product.adminCategory, adminBrand: product.adminBrand, adminTags: product.adminTags } });
    }

    res.status(200).json({ success: true, message: "Product updated", data: product });
  } catch (e) {
    console.error("admin editProduct:", e);
    res.status(500).json({ success: false, message: "Server error", error: e.message });
  }
};

// ── PATCH /api/admin/products/:id/unpublish ────────────────────────────────
const unpublishProduct = async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;
    const adminId = req.user.id;

    if (!reason?.trim()) {
      return res.status(400).json({ success: false, message: "A reason is required before unpublishing" });
    }

    const oid = toOid(id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid product ID" });

    const product = await Product.findById(oid);
    if (!product) return res.status(404).json({ success: false, message: "Product not found" });
    if (product.isDeleted)
      return res.status(400).json({ success: false, message: "Cannot unpublish a deleted product" });

    product.adminStatus       = "unpublished";
    product.unpublishedBy     = adminId;
    product.unpublishedReason = reason.trim();
    product.unpublishedAt     = new Date();
    await product.save();

    const admin = await User.findById(adminId).select("userName").lean();
    await logAction({
      adminId, adminName: admin?.userName || "Admin", productId: oid,
      action: "UNPUBLISH", reason: reason.trim(),
      previousValues: { adminStatus: product.adminStatus },
      newValues: { adminStatus: "unpublished" },
    });

    res.status(200).json({ success: true, message: "Product unpublished successfully", data: product });
  } catch (e) {
    console.error("admin unpublishProduct:", e);
    res.status(500).json({ success: false, message: "Server error", error: e.message });
  }
};

// ── PATCH /api/admin/products/:id/publish ─────────────────────────────────
const publishProduct = async (req, res) => {
  try {
    const { id } = req.params;
    const adminId = req.user.id;

    const oid = toOid(id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid product ID" });

    const product = await Product.findById(oid);
    if (!product) return res.status(404).json({ success: false, message: "Product not found" });
    if (product.isDeleted)
      return res.status(400).json({ success: false, message: "Cannot republish a deleted product. Restore it first." });

    // Idempotent — set published regardless of current state
    // (covers both never-unpublished and previously-unpublished products)
    product.adminStatus   = "published";
    product.republishedBy = adminId;
    product.republishedAt = new Date();
    await product.save();

    const admin = await User.findById(adminId).select("userName").lean();
    await logAction({
      adminId, adminName: admin?.userName || "Admin", productId: oid,
      action: "REPUBLISH",
      previousValues: { adminStatus: product.adminStatus },
      newValues: { adminStatus: "published" },
    });

    res.status(200).json({ success: true, message: "Product published successfully", data: product });
  } catch (e) {
    console.error("admin publishProduct:", e);
    res.status(500).json({ success: false, message: "Server error", error: e.message });
  }
};

// ── DELETE /api/admin/products/:id ────────────────────────────────────────
// Soft delete
const softDeleteProduct = async (req, res) => {
  try {
    const { id } = req.params;
    const adminId = req.user.id;

    const oid = toOid(id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid product ID" });

    const product = await Product.findById(oid);
    if (!product) return res.status(404).json({ success: false, message: "Product not found" });
    if (product.isDeleted) return res.status(400).json({ success: false, message: "Product is already deleted" });

    product.isDeleted   = true;
    product.adminStatus = "deleted";
    product.deletedBy   = adminId;
    product.deletedAt   = new Date();
    await product.save();

    const admin = await User.findById(adminId).select("userName").lean();
    await logAction({ adminId, adminName: admin?.userName || "Admin", productId: oid, action: "SOFT_DELETE", previousValues: { isDeleted: false }, newValues: { isDeleted: true } });

    res.status(200).json({ success: true, message: "Product soft-deleted successfully" });
  } catch (e) {
    console.error("admin softDeleteProduct:", e);
    res.status(500).json({ success: false, message: "Server error", error: e.message });
  }
};

// ── PATCH /api/admin/products/:id/restore ─────────────────────────────────
const restoreProduct = async (req, res) => {
  try {
    const { id } = req.params;
    const adminId = req.user.id;

    const oid = toOid(id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid product ID" });

    const product = await Product.findById(oid);
    if (!product) return res.status(404).json({ success: false, message: "Product not found" });
    if (!product.isDeleted) return res.status(400).json({ success: false, message: "Product is not deleted" });

    product.isDeleted   = false;
    product.adminStatus = "published";
    product.restoredBy  = adminId;
    product.restoredAt  = new Date();
    product.deletedBy   = undefined;
    product.deletedAt   = undefined;
    await product.save();

    const admin = await User.findById(adminId).select("userName").lean();
    await logAction({ adminId, adminName: admin?.userName || "Admin", productId: oid, action: "RESTORE", previousValues: { isDeleted: true }, newValues: { isDeleted: false, adminStatus: "published" } });

    res.status(200).json({ success: true, message: "Product restored successfully", data: product });
  } catch (e) {
    console.error("admin restoreProduct:", e);
    res.status(500).json({ success: false, message: "Server error", error: e.message });
  }
};

// ── PATCH /api/admin/products/bulk ────────────────────────────────────────
// body: { action: "unpublish"|"publish"|"delete"|"restore", productIds: [], reason? }
const bulkAction = async (req, res) => {
  try {
    const { action, productIds, reason } = req.body;
    const adminId = req.user.id;

    if (!action || !productIds?.length) {
      return res.status(400).json({ success: false, message: "action and productIds are required" });
    }

    const validActions = ["unpublish", "publish", "delete", "restore"];
    if (!validActions.includes(action)) {
      return res.status(400).json({ success: false, message: `Invalid action. Must be one of: ${validActions.join(", ")}` });
    }

    if (action === "unpublish" && !reason?.trim()) {
      return res.status(400).json({ success: false, message: "A reason is required for bulk unpublish" });
    }

    const oids = productIds.map(toOid).filter(Boolean);
    if (!oids.length) return res.status(400).json({ success: false, message: "No valid product IDs provided" });

    const admin = await User.findById(adminId).select("userName").lean();
    const adminName = admin?.userName || "Admin";

    let updateData = {};
    let auditAction = "";

    if (action === "unpublish") {
      updateData = { adminStatus: "unpublished", unpublishedBy: adminId, unpublishedReason: reason.trim(), unpublishedAt: new Date() };
      auditAction = "BULK_UNPUBLISH";
    } else if (action === "publish") {
      updateData = { adminStatus: "published", republishedBy: adminId, republishedAt: new Date(), isDeleted: false };
      auditAction = "BULK_REPUBLISH";
    } else if (action === "delete") {
      updateData = { isDeleted: true, adminStatus: "deleted", deletedBy: adminId, deletedAt: new Date() };
      auditAction = "BULK_DELETE";
    } else if (action === "restore") {
      updateData = { isDeleted: false, adminStatus: "published", restoredBy: adminId, restoredAt: new Date() };
      auditAction = "BULK_RESTORE";
    }

    // Apply update only to products that need the change
    let matchQuery = { _id: { $in: oids } };
    if (action === "unpublish") matchQuery = { ...matchQuery, isDeleted: { $ne: true }, adminStatus: { $ne: "unpublished" } };
    if (action === "publish")   matchQuery = { ...matchQuery, isDeleted: { $ne: true }, adminStatus: { $ne: "published" } };
    if (action === "delete")    matchQuery = { ...matchQuery, isDeleted: { $ne: true } };
    if (action === "restore")   matchQuery = { ...matchQuery, isDeleted: true };

    const result = await Product.updateMany(matchQuery, { $set: updateData });

    // Audit log each affected product
    const affectedProducts = await Product.find({ _id: { $in: oids } }).select("_id").lean();
    const auditDocs = affectedProducts.map((p) => ({
      productId: p._id,
      adminId,
      adminName,
      action: auditAction,
      reason: reason?.trim() || "",
      newValues: updateData,
    }));
    if (auditDocs.length) await ProductAuditLog.insertMany(auditDocs);

    res.status(200).json({
      success: true,
      message: `Bulk ${action} applied to ${result.modifiedCount} product(s)`,
      modifiedCount: result.modifiedCount,
    });
  } catch (e) {
    console.error("admin bulkAction:", e);
    res.status(500).json({ success: false, message: "Server error", error: e.message });
  }
};

// ── GET /api/admin/products/:id/orders ────────────────────────────────────
const getProductOrders = async (req, res) => {
  try {
    const { id } = req.params;
    const oid = toOid(id);
    if (!oid) return res.status(400).json({ success: false, message: "Invalid product ID" });

    const orders = await Order.find({ "cartItems.productId": oid })
      .populate("userId", "userName email")
      .sort({ orderDate: -1 })
      .limit(100)
      .lean();

    const mapped = orders.map((o) => ({
      _id:           o._id,
      orderId:       "ORD-" + o._id.toString().slice(-8).toUpperCase(),
      customerName:  o.customerName || o.userId?.userName || "Guest",
      customerEmail: o.userId?.email || "",
      orderDate:     o.orderDate,
      orderStatus:   o.orderStatus,
      paymentStatus: o.paymentStatus,
      totalAmount:   o.totalAmount,
      item: o.cartItems.find((c) => c.productId?.toString() === id),
    }));

    res.status(200).json({ success: true, data: mapped, count: mapped.length });
  } catch (e) {
    console.error("admin getProductOrders:", e);
    res.status(500).json({ success: false, message: "Server error", error: e.message });
  }
};

module.exports = {
  getAllProducts,
  getProductStats,
  getProductById,
  editProduct,
  unpublishProduct,
  publishProduct,
  softDeleteProduct,
  restoreProduct,
  bulkAction,
  getProductOrders,
};
