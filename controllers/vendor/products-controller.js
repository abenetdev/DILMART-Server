const { imageUploadUtil, multiMediaUploadUtil } = require("../../helpers/cloudinary");
const { getUserId, vendorProductFilter } = require("../../helpers/vendor");
const Product = require("../../models/Product");

function normalizeVendorProduct(p) {
  return {
    ...p,
    name: p.name || p.title || "",
    images:
      p.images?.length > 0 ? p.images : p.image ? [p.image] : [],
    stock: p.stock !== undefined ? p.stock : p.totalStock ?? 0,
  };
}

// ── Image Upload (single — kept for store logo/banner) ────────────────────
const handleImageUpload = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: "No file uploaded" });
    }
    const b64 = Buffer.from(req.file.buffer).toString("base64");
    const url  = "data:" + req.file.mimetype + ";base64," + b64;
    const result = await imageUploadUtil(url);
    res.json({ success: true, result });
  } catch (error) {
    console.log(error);
    res.status(500).json({ success: false, message: "Image upload failed" });
  }
};

// ── Multi-media upload: up to 4 images + 1 video ──────────────────────────
const handleMultiMediaUpload = async (req, res) => {
  try {
    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ success: false, message: "No files uploaded" });
    }

    const imageFiles = req.files.filter((f) => f.mimetype.startsWith("image/"));
    const videoFiles = req.files.filter((f) => f.mimetype.startsWith("video/"));

    if (imageFiles.length > 4) {
      return res.status(400).json({ success: false, message: "Maximum 4 images allowed" });
    }
    if (videoFiles.length > 1) {
      return res.status(400).json({ success: false, message: "Maximum 1 video allowed" });
    }

    const uploaded = await multiMediaUploadUtil(req.files);

    const images = uploaded.filter((u) => u.resourceType === "image").map((u) => u.url);
    const video  = uploaded.find((u)  => u.resourceType === "video")?.url || null;

    res.json({ success: true, images, video });
  } catch (error) {
    console.error("handleMultiMediaUpload:", error);
    res.status(500).json({ success: false, message: "Upload failed", error: error.message });
  }
};

// ── Add Product ────────────────────────────────────────────────────────────
const addProduct = async (req, res) => {
  try {
    const vendorId = getUserId(req);
    if (!vendorId) {
      return res.status(401).json({ success: false, message: "Unauthorized vendor" });
    }

    const { name, description, price, salePrice, stock, category, brand, images, video, status, superDeal, condition, hasWarranty, warrantyPeriod, warrantyDetails, hasSize, sizes } = req.body;

    if (!name || !description || price === undefined || stock === undefined || !category) {
      return res.status(400).json({
        success: false,
        message: "name, description, price, stock and category are required",
      });
    }

    const numPrice     = Number(price);
    const numSalePrice = Number(salePrice) || 0;
    const numStock     = Number(stock);

    if (isNaN(numPrice) || numPrice <= 0) {
      return res.status(400).json({ success: false, message: "Price must be greater than 0." });
    }
    if (numSalePrice !== 0 && (isNaN(numSalePrice) || numSalePrice <= 0)) {
      return res.status(400).json({ success: false, message: "Sales price must be greater than 0." });
    }
    if (numSalePrice > 0 && numSalePrice >= numPrice) {
      return res.status(400).json({ success: false, message: "Sales price must be less than the regular price." });
    }
    if (isNaN(numStock) || numStock < 0) {
      return res.status(400).json({ success: false, message: "Stock cannot be negative." });
    }

    // If condition was sent as an empty string (placeholder), treat as null
    const resolvedCondition = (condition === "" || condition === undefined) ? null : condition;
    // If hasWarranty was sent as an empty string (placeholder), treat as null
    const resolvedHasWarranty = (hasWarranty === "" || hasWarranty === undefined) ? null : hasWarranty;
    // If hasSize was sent as an empty string (placeholder), treat as null
    const resolvedHasSize = (hasSize === "" || hasSize === undefined) ? null : hasSize;

    const newProduct = new Product({
      storeId:    vendorId,
      name,
      description,
      price:      Number(price),
      salePrice:  Number(salePrice) || 0,
      stock:      Number(stock),
      category,
      brand:      brand || "",
      images:     images || [],
      video:      video  || "",
      status:     status || "active",
      superDeal:  superDeal || { isActive: false, dealPrice: 0, dealTitle: "", expiresAt: null },
      condition:       resolvedCondition,
      hasWarranty:     resolvedHasWarranty,
      warrantyPeriod:  warrantyPeriod   || "",
      warrantyDetails: warrantyDetails  || "",
      hasSize:    resolvedHasSize,
      sizes:      Array.isArray(sizes) ? sizes : [],
      // keep legacy fields in sync
      title:      name,
      totalStock: Number(stock),
      image:      images?.[0] || "",
    });

    await newProduct.save();

    res.status(201).json({ success: true, data: newProduct, message: "Product created" });
  } catch (e) {
    console.log(e);
    res.status(500).json({ success: false, message: "Error creating product", error: e.message });
  }
};

// ── Fetch All Products for This Vendor (paginated) ────────────────────────
const fetchAllProducts = async (req, res) => {
  try {
    const vendorId = getUserId(req);
    if (!vendorId) {
      return res.status(401).json({ success: false, message: "Unauthorized vendor" });
    }

    const { status, category, search } = req.query;

    // Pagination — page is 1-indexed, limit defaults to 20
    const page  = Math.max(1, parseInt(req.query.page,  10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const skip  = (page - 1) * limit;

    const query = { ...vendorProductFilter(vendorId) };
    if (status && status !== "all") query.status = status;
    if (category && category !== "all") query.category = category;
    if (search) query.$text = { $search: search };

    // Run count and page fetch in parallel — single round-trip cost
    const [totalCount, products] = await Promise.all([
      Product.countDocuments(query),
      Product.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    ]);

    const hasNextPage = skip + products.length < totalCount;

    res.status(200).json({
      success: true,
      data: products.map(normalizeVendorProduct),
      count: products.length,
      totalCount,
      page,
      limit,
      hasNextPage,
    });
  } catch (e) {
    console.log(e);
    res.status(500).json({ success: false, message: "Error fetching products", error: e.message });
  }
};

// ── Edit Product ──────────────────────────────────────────────────────────
const editProduct = async (req, res) => {
  try {
    const vendorId = getUserId(req);
    if (!vendorId) {
      return res.status(401).json({ success: false, message: "Unauthorized vendor" });
    }

    const { id }   = req.params;
    const { name, description, price, salePrice, stock, category, brand, images, video, status, superDeal, condition, hasWarranty, warrantyPeriod, warrantyDetails, hasSize, sizes } = req.body;

    const product = await Product.findOne({ _id: id, ...vendorProductFilter(vendorId) });
    if (!product) {
      return res.status(404).json({ success: false, message: "Product not found" });
    }

    if (name        !== undefined) product.name        = name;
    if (description !== undefined) product.description = description;
    if (price       !== undefined) product.price       = Number(price);
    if (salePrice   !== undefined) product.salePrice   = Number(salePrice);
    if (stock       !== undefined) product.stock       = Number(stock);
    if (category    !== undefined) product.category    = category;
    if (brand       !== undefined) product.brand       = brand;
    if (images      !== undefined) product.images      = images;
    if (video       !== undefined) product.video       = video;
    if (status      !== undefined) product.status      = status;
    if (superDeal   !== undefined) product.superDeal   = superDeal;
    // Treat empty-string placeholder as null (switch ON but no selection made)
    if (condition   !== undefined) product.condition   = (condition   === "" ? null : condition);
    if (hasWarranty !== undefined) product.hasWarranty = (hasWarranty === "" ? null : hasWarranty);
    if (warrantyPeriod   !== undefined) product.warrantyPeriod   = warrantyPeriod;
    if (warrantyDetails  !== undefined) product.warrantyDetails  = warrantyDetails;
    if (hasSize !== undefined) product.hasSize = (hasSize === "" ? null : hasSize);
    if (sizes   !== undefined) product.sizes   = Array.isArray(sizes) ? sizes : [];

    // Validate resolved numeric fields before saving
    if (isNaN(product.price) || product.price <= 0) {
      return res.status(400).json({ success: false, message: "Price must be greater than 0." });
    }
    if (product.salePrice !== 0 && (isNaN(product.salePrice) || product.salePrice <= 0)) {
      return res.status(400).json({ success: false, message: "Sales price must be greater than 0." });
    }
    if (product.salePrice > 0 && product.salePrice >= product.price) {
      return res.status(400).json({ success: false, message: "Sales price must be less than the regular price." });
    }
    if (isNaN(product.stock) || product.stock < 0) {
      return res.status(400).json({ success: false, message: "Stock cannot be negative." });
    }

    // keep legacy fields in sync
    product.title      = product.name;
    product.totalStock = product.stock;
    product.image      = product.images?.[0] || "";

    await product.save();

    res.status(200).json({ success: true, data: product, message: "Product updated" });
  } catch (e) {
    console.log(e);
    res.status(500).json({ success: false, message: "Error updating product", error: e.message });
  }
};

// ── Delete Product ────────────────────────────────────────────────────────
const deleteProduct = async (req, res) => {
  try {
    const vendorId = getUserId(req);
    if (!vendorId) {
      return res.status(401).json({ success: false, message: "Unauthorized vendor" });
    }

    const { id }   = req.params;

    const product = await Product.findOneAndDelete({ _id: id, ...vendorProductFilter(vendorId) });
    if (!product) {
      return res.status(404).json({ success: false, message: "Product not found" });
    }

    res.status(200).json({ success: true, message: "Product deleted" });
  } catch (e) {
    console.log(e);
    res.status(500).json({ success: false, message: "Error deleting product", error: e.message });
  }
};

// ── Get Single Product ────────────────────────────────────────────────────
const getProductById = async (req, res) => {
  try {
    const vendorId = getUserId(req);
    if (!vendorId) {
      return res.status(401).json({ success: false, message: "Unauthorized vendor" });
    }

    const { id }   = req.params;

    const product = await Product.findOne({ _id: id, ...vendorProductFilter(vendorId) });
    if (!product) {
      return res.status(404).json({ success: false, message: "Product not found" });
    }

    res.status(200).json({ success: true, data: product });
  } catch (e) {
    console.log(e);
    res.status(500).json({ success: false, message: "Error fetching product", error: e.message });
  }
};

// ── Bulk Status Update ────────────────────────────────────────────────────
const bulkUpdateStatus = async (req, res) => {
  try {
    const vendorId = getUserId(req);
    if (!vendorId) {
      return res.status(401).json({ success: false, message: "Unauthorized vendor" });
    }

    const { productIds, status } = req.body;

    if (!productIds?.length || !status) {
      return res.status(400).json({ success: false, message: "productIds and status required" });
    }

    const result = await Product.updateMany(
      { _id: { $in: productIds }, ...vendorProductFilter(vendorId) },
      { status }
    );

    res.status(200).json({ success: true, message: `${result.modifiedCount} products updated` });
  } catch (e) {
    console.log(e);
    res.status(500).json({ success: false, message: "Bulk update failed" });
  }
};

// ── Set / Update Super Deal ────────────────────────────────────────────────
const setSuperDeal = async (req, res) => {
  try {
    const vendorId = getUserId(req);
    if (!vendorId) return res.status(401).json({ success: false, message: "Unauthorized vendor" });

    const { id } = req.params;
    const { dealPrice, dealTitle, expiresAt } = req.body;

    if (!dealPrice || !expiresAt) {
      return res.status(400).json({ success: false, message: "dealPrice and expiresAt are required" });
    }

    const expiry = new Date(expiresAt);
    if (isNaN(expiry) || expiry <= new Date()) {
      return res.status(400).json({ success: false, message: "expiresAt must be a future date" });
    }

    const product = await Product.findOne({ _id: id, ...vendorProductFilter(vendorId) });
    if (!product) return res.status(404).json({ success: false, message: "Product not found" });

    if (Number(dealPrice) >= product.price) {
      return res.status(400).json({ success: false, message: "Deal price must be lower than the regular price" });
    }

    product.superDeal = {
      isActive:  true,
      dealPrice: Number(dealPrice),
      dealTitle: dealTitle || "⚡ Super Deal",
      expiresAt: expiry,
    };

    await product.save();
    res.status(200).json({ success: true, data: product, message: "Super deal activated" });
  } catch (e) {
    console.error("setSuperDeal:", e);
    res.status(500).json({ success: false, message: "Error setting super deal" });
  }
};

// ── Cancel Super Deal ─────────────────────────────────────────────────────
const cancelSuperDeal = async (req, res) => {
  try {
    const vendorId = getUserId(req);
    if (!vendorId) return res.status(401).json({ success: false, message: "Unauthorized vendor" });

    const { id } = req.params;
    const product = await Product.findOne({ _id: id, ...vendorProductFilter(vendorId) });
    if (!product) return res.status(404).json({ success: false, message: "Product not found" });

    product.superDeal = { isActive: false, dealPrice: 0, dealTitle: "", expiresAt: null };
    await product.save();

    res.status(200).json({ success: true, message: "Super deal cancelled" });
  } catch (e) {
    console.error("cancelSuperDeal:", e);
    res.status(500).json({ success: false, message: "Error cancelling super deal" });
  }
};

module.exports = {
  handleImageUpload,
  handleMultiMediaUpload,
  addProduct, fetchAllProducts,
  editProduct, deleteProduct, getProductById, bulkUpdateStatus,
  setSuperDeal, cancelSuperDeal,
};
