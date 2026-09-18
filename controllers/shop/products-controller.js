const Product = require("../../models/Product");
const Store = require("../../models/Store");

const getFilteredProducts = async (req, res) => {
  try {
    const {
      category = [],
      brand    = [],
      sortBy   = "price-lowtohigh",
      page     = 1,
      limit    = 12,
    } = req.query;

    // Only show active, admin-published, non-deleted products on the shop side
    let filters = {
      status:      "active",
      adminStatus: { $ne: "unpublished" },
      isDeleted:   { $ne: true },
    };

    if (category.length) {
      filters.category = { $in: category.split(",") };
    }

    if (brand.length) {
      filters.brand = { $in: brand.split(",") };
    }

    let sort = {};
    switch (sortBy) {
      case "price-lowtohigh":  sort.price = 1;           break;
      case "price-hightolow":  sort.price = -1;          break;
      case "title-atoz":       sort.title = 1;           break;
      case "title-ztoa":       sort.title = -1;          break;
      case "best-reviewed":    sort.averageReview = -1;  break;
      default:                 sort.price = 1;           break;
    }

    const pageNum  = Math.max(1, parseInt(page,  10) || 1);
    const limitNum = Math.max(1, parseInt(limit, 10) || 12);
    const skip     = (pageNum - 1) * limitNum;

    const total    = await Product.countDocuments(filters);
    const products = await Product.find(filters).sort(sort).skip(skip).limit(limitNum).lean();

    // Normalise each product so the front-end always gets consistent fields
    const normalised = products.map(normaliseProduct);

    res.status(200).json({
      success: true,
      data:    normalised,
      hasMore: skip + normalised.length < total,
      total,
    });
  } catch (error) {
    console.log(error);
    res.status(500).json({ success: false, message: "Some error occured" });
  }
};

const getProductDetails = async (req, res) => {
  try {
    const { id } = req.params;
    const product = await Product.findById(id).lean();

    if (!product || product.status !== "active" || product.adminStatus === "unpublished" || product.isDeleted) {
      return res.status(404).json({ success: false, message: "Product not found!" });
    }

    let store = null;
    if (product.storeId) {
      store = await Store.findOne({ ownerId: product.storeId })
        .select("storeName slug logo businessCategory description status")
        .lean();
      if (store?.status !== "active") store = null;
    }

    const relatedProducts = await Product.find({
      _id:         { $ne: product._id },
      status:      "active",
      adminStatus: { $ne: "unpublished" },
      isDeleted:   { $ne: true },
      category:    product.category,
    })
      .sort({ createdAt: -1 })
      .limit(4)
      .lean();

    res.status(200).json({
      success: true,
      data: {
        ...normaliseProduct(product),
        store: store
          ? {
              storeName: store.storeName,
              slug: store.slug,
              logo: store.logo,
              businessCategory: store.businessCategory,
              description: store.description,
            }
          : null,
        relatedProducts: relatedProducts.map(normaliseProduct),
      },
    });
  } catch (error) {
    console.log(error);
    res.status(500).json({ success: false, message: "Some error occured" });
  }
};

// ── Normaliser: maps new vendor fields → legacy shop fields ───────────────
function normaliseProduct(p) {
  return {
    ...p,
    // title → use name if title is missing
    title:      p.name  || p.title  || "",
    name:       p.name  || p.title  || "",
    // image → use first element of images[] if image is missing
    image:      (p.images && p.images.length > 0) ? p.images[0] : (p.image || ""),
    images:     (p.images && p.images.length > 0) ? p.images : (p.image ? [p.image] : []),
    // stock / totalStock
    totalStock: p.stock !== undefined ? p.stock : (p.totalStock || 0),
    stock:      p.stock !== undefined ? p.stock : (p.totalStock || 0),
    // always expose slug (may be null for legacy products not yet migrated)
    slug:       p.slug || null,
  };
}

// ── GET /api/shop/products/super-deals ────────────────────────────────────
// Look up a product by its public URL slug.
// Returns the same shape as getProductDetails so the frontend can reuse
// the same Redux state and component without any extra handling.
const getProductDetailsBySlug = async (req, res) => {
  try {
    const { slug } = req.params;

    // Basic slug validation — only lowercase letters, numbers and hyphens
    if (!slug || !/^[a-z0-9-]+$/.test(slug)) {
      return res.status(404).json({ success: false, message: "Product not found!" });
    }

    const product = await Product.findOne({
      slug,
      status:      "active",
      adminStatus: { $ne: "unpublished" },
      isDeleted:   { $ne: true },
    }).lean();

    if (!product) {
      return res.status(404).json({ success: false, message: "Product not found!" });
    }

    let store = null;
    if (product.storeId) {
      store = await Store.findOne({ ownerId: product.storeId })
        .select("storeName slug logo businessCategory description status")
        .lean();
      if (store?.status !== "active") store = null;
    }

    const relatedProducts = await Product.find({
      _id:         { $ne: product._id },
      status:      "active",
      adminStatus: { $ne: "unpublished" },
      isDeleted:   { $ne: true },
      category:    product.category,
    })
      .sort({ createdAt: -1 })
      .limit(4)
      .lean();

    res.status(200).json({
      success: true,
      data: {
        ...normaliseProduct(product),
        store: store
          ? {
              storeName:        store.storeName,
              slug:             store.slug,
              logo:             store.logo,
              businessCategory: store.businessCategory,
              description:      store.description,
            }
          : null,
        relatedProducts: relatedProducts.map(normaliseProduct),
      },
    });
  } catch (error) {
    console.log(error);
    res.status(500).json({ success: false, message: "Some error occured" });
  }
};
async function getSuperDeals(req, res) {
  try {
    const now = new Date();
    const { sort = "expiry", category, page = 1, limit = 20 } = req.query;

    const query = {
      status:      "active",
      adminStatus: { $ne: "unpublished" },
      isDeleted:   { $ne: true },
      "superDeal.isActive":  true,
      "superDeal.expiresAt": { $gt: now },
    };

    if (category && category !== "all") query.category = category;

    let sortObj = {};
    switch (sort) {
      case "expiry":    sortObj = { "superDeal.expiresAt": 1 }; break;  // soonest first
      case "discount":  sortObj = { "superDeal.dealPrice": 1 }; break;  // cheapest deal first
      case "newest":    sortObj = { createdAt: -1 }; break;
      default:          sortObj = { "superDeal.expiresAt": 1 };
    }

    const skip  = (Number(page) - 1) * Number(limit);
    const total = await Product.countDocuments(query);

    const products = await Product.find(query)
      .sort(sortObj)
      .skip(skip)
      .limit(Number(limit))
      .lean();

    res.status(200).json({
      success: true,
      data: products.map(normaliseProduct),
      pagination: {
        total,
        page:       Number(page),
        limit:      Number(limit),
        totalPages: Math.ceil(total / Number(limit)),
      },
    });
  } catch (e) {
    console.error("getSuperDeals:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
}

module.exports = { getFilteredProducts, getProductDetails, getProductDetailsBySlug, normaliseProduct, getSuperDeals };
