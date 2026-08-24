const cloudinary = require("cloudinary").v2;
const Brand      = require("../models/Brand");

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
    folder: "brands",
    resource_type: "image",
  });
}

// ── PUBLIC / SHOP ──────────────────────────────────────────────────────────

// GET /api/shop/brands  — all active brands
const getActiveBrands = async (req, res) => {
  try {
    const brands = await Brand.find({ isActive: true })
      .sort({ displayOrder: 1, name: 1 })
      .lean();
    res.status(200).json({ success: true, data: brands });
  } catch (e) {
    console.error("getActiveBrands:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── ADMIN ──────────────────────────────────────────────────────────────────

// GET /api/admin/brands  — all brands (active + inactive)
const adminGetAllBrands = async (req, res) => {
  try {
    const brands = await Brand.find()
      .sort({ displayOrder: 1, name: 1 })
      .lean();
    res.status(200).json({ success: true, data: brands });
  } catch (e) {
    console.error("adminGetAllBrands:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// POST /api/admin/brands
const adminCreateBrand = async (req, res) => {
  try {
    const { name, slug: customSlug, description, displayOrder, isActive } = req.body;

    if (!name?.trim()) {
      return res.status(400).json({ success: false, message: "Brand name is required" });
    }

    const slug = customSlug ? slugify(customSlug) : slugify(name);

    const existing = await Brand.findOne({ slug });
    if (existing) {
      return res.status(400).json({
        success: false,
        message: `Slug "${slug}" is already in use. Choose a different name or slug.`,
      });
    }

    let image = "";
    let imagePublicId = "";
    if (req.file) {
      const result  = await uploadImageBuffer(req.file.buffer, req.file.mimetype);
      image         = result.secure_url;
      imagePublicId = result.public_id;
    }

    const brand = await Brand.create({
      name:         name.trim(),
      slug,
      description:  description || "",
      image,
      imagePublicId,
      displayOrder: displayOrder !== undefined ? Number(displayOrder) : 0,
      isActive:     isActive !== undefined ? Boolean(JSON.parse(String(isActive))) : true,
    });

    res.status(201).json({ success: true, message: "Brand created", data: brand });
  } catch (e) {
    console.error("adminCreateBrand:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// PATCH /api/admin/brands/:id
const adminUpdateBrand = async (req, res) => {
  try {
    const { id } = req.params;
    const brand = await Brand.findById(id);
    if (!brand) return res.status(404).json({ success: false, message: "Brand not found" });

    const { name, slug: customSlug, description, displayOrder, isActive } = req.body;

    if (name !== undefined)         brand.name         = name.trim();
    if (description !== undefined)  brand.description  = description;
    if (displayOrder !== undefined) brand.displayOrder = Number(displayOrder);
    if (isActive !== undefined)     brand.isActive     = Boolean(JSON.parse(String(isActive)));

    // Slug update — only if explicitly provided and different
    if (customSlug && slugify(customSlug) !== brand.slug) {
      const newSlug = slugify(customSlug);
      const conflict = await Brand.findOne({ slug: newSlug, _id: { $ne: id } });
      if (conflict) {
        return res.status(400).json({ success: false, message: `Slug "${newSlug}" is already in use.` });
      }
      brand.slug = newSlug;
    }

    // Image update
    if (req.file) {
      if (brand.imagePublicId) {
        try { await cloudinary.uploader.destroy(brand.imagePublicId); } catch (_) {}
      }
      const result      = await uploadImageBuffer(req.file.buffer, req.file.mimetype);
      brand.image         = result.secure_url;
      brand.imagePublicId = result.public_id;
    }

    await brand.save();
    res.status(200).json({ success: true, message: "Brand updated", data: brand });
  } catch (e) {
    console.error("adminUpdateBrand:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// DELETE /api/admin/brands/:id
const adminDeleteBrand = async (req, res) => {
  try {
    const { id } = req.params;
    const brand = await Brand.findById(id);
    if (!brand) return res.status(404).json({ success: false, message: "Brand not found" });

    // Check for products using this brand slug
    const Product = require("../models/Product");
    const productCount = await Product.countDocuments({ brand: brand.slug, isDeleted: { $ne: true } });
    if (productCount > 0) {
      return res.status(400).json({
        success: false,
        message: `Cannot delete: ${productCount} product(s) are assigned to this brand. Reassign them first.`,
      });
    }

    if (brand.imagePublicId) {
      try { await cloudinary.uploader.destroy(brand.imagePublicId); } catch (_) {}
    }

    await brand.deleteOne();
    res.status(200).json({ success: true, message: "Brand deleted" });
  } catch (e) {
    console.error("adminDeleteBrand:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// PATCH /api/admin/brands/:id/toggle-active
const adminToggleBrandActive = async (req, res) => {
  try {
    const brand = await Brand.findById(req.params.id);
    if (!brand) return res.status(404).json({ success: false, message: "Brand not found" });
    brand.isActive = !brand.isActive;
    await brand.save();
    res.status(200).json({
      success: true,
      message: `Brand ${brand.isActive ? "activated" : "deactivated"}`,
      data: brand,
    });
  } catch (e) {
    console.error("adminToggleBrandActive:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

module.exports = {
  // Shop (public)
  getActiveBrands,
  // Admin
  adminGetAllBrands,
  adminCreateBrand,
  adminUpdateBrand,
  adminDeleteBrand,
  adminToggleBrandActive,
};
