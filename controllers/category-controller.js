const cloudinary = require("cloudinary").v2;
const Category   = require("../models/Category");

// ── Helpers ────────────────────────────────────────────────────────────────

function slugify(str) {
  return str
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .slice(0, 80);
}

async function uploadImageBuffer(buffer, mimetype) {
  const b64     = Buffer.from(buffer).toString("base64");
  const dataUri = `data:${mimetype};base64,${b64}`;
  return cloudinary.uploader.upload(dataUri, {
    folder: "categories",
    resource_type: "image",
  });
}

// ── PUBLIC / SHOP ──────────────────────────────────────────────────────────

// GET /api/shop/categories        — all active categories (optionally by parent)
const getActiveCategories = async (req, res) => {
  try {
    const { parent } = req.query; // "root" | ObjectId | omit = all active

    const query = { isActive: true };
    if (parent === "root")          query.parentCategory = null;
    else if (parent)                query.parentCategory = parent;

    const cats = await Category.find(query)
      .populate("parentCategory", "name slug")
      .sort({ displayOrder: 1, name: 1 })
      .lean();

    res.status(200).json({ success: true, data: cats });
  } catch (e) {
    console.error("getActiveCategories:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// GET /api/shop/categories/featured  — isFeatured + isActive, sorted by displayOrder
const getFeaturedCategories = async (req, res) => {
  try {
    const cats = await Category.find({ isActive: true, isFeatured: true })
      .sort({ displayOrder: 1, name: 1 })
      .lean();

    res.status(200).json({ success: true, data: cats });
  } catch (e) {
    console.error("getFeaturedCategories:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// GET /api/shop/categories/:slug
const getCategoryBySlug = async (req, res) => {
  try {
    const cat = await Category.findOne({ slug: req.params.slug, isActive: true })
      .populate("parentCategory", "name slug")
      .lean();

    if (!cat) return res.status(404).json({ success: false, message: "Category not found" });

    // Also fetch immediate children
    const children = await Category.find({ parentCategory: cat._id, isActive: true })
      .sort({ displayOrder: 1, name: 1 })
      .lean();

    res.status(200).json({ success: true, data: { ...cat, children } });
  } catch (e) {
    console.error("getCategoryBySlug:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── ADMIN ──────────────────────────────────────────────────────────────────

// GET /api/admin/categories  — all categories (active + inactive), tree-ready
const adminGetAllCategories = async (req, res) => {
  try {
    const cats = await Category.find()
      .populate("parentCategory", "name slug")
      .sort({ displayOrder: 1, name: 1 })
      .lean();

    res.status(200).json({ success: true, data: cats });
  } catch (e) {
    console.error("adminGetAllCategories:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// POST /api/admin/categories
const adminCreateCategory = async (req, res) => {
  try {
    const {
      name,
      slug: customSlug,
      description,
      color,
      parentCategory,
      displayOrder,
      isActive,
      isFeatured,
    } = req.body;

    if (!name?.trim()) {
      return res.status(400).json({ success: false, message: "Category name is required" });
    }

    const slug = customSlug ? slugify(customSlug) : slugify(name);

    // Ensure slug is unique
    const existing = await Category.findOne({ slug });
    if (existing) {
      return res.status(400).json({
        success: false,
        message: `Slug "${slug}" is already in use. Choose a different name or slug.`,
      });
    }

    // Image upload
    let image = "";
    let imagePublicId = "";
    if (req.file) {
      const result  = await uploadImageBuffer(req.file.buffer, req.file.mimetype);
      image         = result.secure_url;
      imagePublicId = result.public_id;
    }

    const cat = await Category.create({
      name:           name.trim(),
      slug,
      description:    description || "",
      image,
      imagePublicId,
      color:          color || "#f3f4f6",
      parentCategory: parentCategory || null,
      displayOrder:   displayOrder !== undefined ? Number(displayOrder) : 0,
      isActive:       isActive !== undefined ? Boolean(JSON.parse(String(isActive))) : true,
      isFeatured:     isFeatured !== undefined ? Boolean(JSON.parse(String(isFeatured))) : false,
    });

    res.status(201).json({ success: true, message: "Category created", data: cat });
  } catch (e) {
    console.error("adminCreateCategory:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// PATCH /api/admin/categories/:id
const adminUpdateCategory = async (req, res) => {
  try {
    const { id } = req.params;
    const cat = await Category.findById(id);
    if (!cat) return res.status(404).json({ success: false, message: "Category not found" });

    const {
      name,
      slug: customSlug,
      description,
      color,
      parentCategory,
      displayOrder,
      isActive,
      isFeatured,
    } = req.body;

    if (name !== undefined)        cat.name        = name.trim();
    if (description !== undefined) cat.description = description;
    if (color !== undefined)       cat.color       = color;
    if (displayOrder !== undefined) cat.displayOrder = Number(displayOrder);
    if (isActive !== undefined)    cat.isActive    = Boolean(JSON.parse(String(isActive)));
    if (isFeatured !== undefined)  cat.isFeatured  = Boolean(JSON.parse(String(isFeatured)));

    // Prevent circular parent assignment
    if (parentCategory !== undefined) {
      if (parentCategory === "" || parentCategory === "null" || parentCategory === null) {
        cat.parentCategory = null;
      } else if (parentCategory.toString() !== id.toString()) {
        cat.parentCategory = parentCategory;
      }
    }

    // Slug update (only if explicitly provided and different)
    if (customSlug && slugify(customSlug) !== cat.slug) {
      const newSlug = slugify(customSlug);
      const conflict = await Category.findOne({ slug: newSlug, _id: { $ne: id } });
      if (conflict) {
        return res.status(400).json({ success: false, message: `Slug "${newSlug}" is already in use.` });
      }
      cat.slug = newSlug;
    } else if (name !== undefined && !customSlug) {
      // Auto-update slug only if no custom slug provided and name changed
      // (keep old slug to avoid breaking existing product category values)
    }

    // Image update
    if (req.file) {
      // Delete old image from Cloudinary
      if (cat.imagePublicId) {
        try { await cloudinary.uploader.destroy(cat.imagePublicId); } catch (_) {}
      }
      const result  = await uploadImageBuffer(req.file.buffer, req.file.mimetype);
      cat.image         = result.secure_url;
      cat.imagePublicId = result.public_id;
    }

    await cat.save();
    res.status(200).json({ success: true, message: "Category updated", data: cat });
  } catch (e) {
    console.error("adminUpdateCategory:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// DELETE /api/admin/categories/:id  — safe delete (only if no children)
const adminDeleteCategory = async (req, res) => {
  try {
    const { id } = req.params;
    const cat = await Category.findById(id);
    if (!cat) return res.status(404).json({ success: false, message: "Category not found" });

    // Check for children
    const childCount = await Category.countDocuments({ parentCategory: id });
    if (childCount > 0) {
      return res.status(400).json({
        success: false,
        message: `Cannot delete: this category has ${childCount} subcategory(ies). Remove them first.`,
      });
    }

    // Check for products using this category slug
    const Product = require("../models/Product");
    const productCount = await Product.countDocuments({ category: cat.slug, isDeleted: { $ne: true } });
    if (productCount > 0) {
      return res.status(400).json({
        success: false,
        message: `Cannot delete: ${productCount} product(s) are assigned to this category. Reassign them first.`,
      });
    }

    // Delete Cloudinary image
    if (cat.imagePublicId) {
      try { await cloudinary.uploader.destroy(cat.imagePublicId); } catch (_) {}
    }

    await cat.deleteOne();
    res.status(200).json({ success: true, message: "Category deleted" });
  } catch (e) {
    console.error("adminDeleteCategory:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// PATCH /api/admin/categories/:id/toggle-active
const adminToggleActive = async (req, res) => {
  try {
    const cat = await Category.findById(req.params.id);
    if (!cat) return res.status(404).json({ success: false, message: "Category not found" });
    cat.isActive = !cat.isActive;
    await cat.save();
    res.status(200).json({ success: true, message: `Category ${cat.isActive ? "activated" : "deactivated"}`, data: cat });
  } catch (e) {
    console.error("adminToggleActive:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// PATCH /api/admin/categories/:id/toggle-featured
const adminToggleFeatured = async (req, res) => {
  try {
    const cat = await Category.findById(req.params.id);
    if (!cat) return res.status(404).json({ success: false, message: "Category not found" });
    cat.isFeatured = !cat.isFeatured;
    await cat.save();
    res.status(200).json({ success: true, message: `Category ${cat.isFeatured ? "marked as featured" : "removed from featured"}`, data: cat });
  } catch (e) {
    console.error("adminToggleFeatured:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

module.exports = {
  // Shop (public)
  getActiveCategories,
  getFeaturedCategories,
  getCategoryBySlug,
  // Admin
  adminGetAllCategories,
  adminCreateCategory,
  adminUpdateCategory,
  adminDeleteCategory,
  adminToggleActive,
  adminToggleFeatured,
};
