const mongoose = require("mongoose");

// ── Public slug helpers ────────────────────────────────────────────────────

/**
 * Convert a product name to a URL-safe base slug.
 * - Strips non-ASCII / Amharic characters (keeps only a-z 0-9 space hyphen)
 * - Lowercases, collapses spaces/hyphens, trims, caps at 60 chars
 * - Falls back to "product" when nothing printable remains
 */
function nameToBaseSlug(name) {
  if (!name || typeof name !== "string") return "product";
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")   // strip non-ASCII incl. Amharic → space
    .replace(/[\s-]+/g, "-")          // spaces/hyphens → single hyphen
    .replace(/^-+|-+$/g, "")          // trim leading/trailing hyphens
    .slice(0, 60)
    .replace(/-+$/, "");              // trim trailing hyphen after slice
  return base || "product";
}

/**
 * Generate a unique slug for a product.
 * Checks the DB and appends -2, -3, … until no collision.
 * Pass `existingId` to exclude the product being updated from the collision check.
 *
 * @param {string}   name
 * @param {ObjectId} [existingId]   — _id of the product being updated (to skip self)
 * @returns {Promise<string>}
 */
async function generateUniqueSlug(name, existingId) {
  const Product = mongoose.model("Product");
  const base    = nameToBaseSlug(name);

  // Try base slug first
  const query = existingId
    ? { slug: base, _id: { $ne: existingId } }
    : { slug: base };

  const collision = await Product.exists(query);
  if (!collision) return base;

  // Append incrementing suffix
  for (let n = 2; n <= 9999; n++) {
    const candidate = `${base}-${n}`;
    const q = existingId
      ? { slug: candidate, _id: { $ne: existingId } }
      : { slug: candidate };
    if (!(await Product.exists(q))) return candidate;
  }

  // Absolute fallback — append timestamp fragment
  return `${base}-${Date.now().toString(36)}`;
}

const ProductSchema = new mongoose.Schema(
  {
    // ── Vendor reference ───────────────────────────────────────────────────
    storeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Store",
      required: false,
    },

    // ── New canonical fields (used by vendor dashboard) ────────────────────
    name: {
      type: String,
      trim: true,
    },
    description: {
      type: String,
      default: "",
    },
    price: {
      type: Number,
      required: true,
      min: 0,
    },
    salePrice: {
      type: Number,
      min: 0,
      default: 0,
    },
    stock: {
      type: Number,
      min: 0,
      default: 0,
    },
    category: {
      type: String,
      required: true,
    },
    brand: {
      type: String,
      default: "",
    },
    // Multiple images from vendor upload (max 4)
    images: {
      type: [String],
      default: [],
    },
    // One optional product video
    video: {
      type: String,
      default: "",
    },
    status: {
      type: String,
      enum: ["active", "inactive"],
      default: "active",
    },

    // ── Legacy fields (kept in sync for the shop controllers) ─────────────
    // These are AUTO-UPDATED by the pre-save hook below.
    // Do NOT write to these directly — write to name/images/stock instead.
    title: {
      type: String,
    },
    image: {
      type: String,
      default: "",
    },
    totalStock: {
      type: Number,
      default: 0,
    },
    averageReview: {
      type: Number,
      default: 0,
    },

    // ── Super Deal ─────────────────────────────────────────────────────────
    superDeal: {
      isActive:   { type: Boolean, default: false },
      dealPrice:  { type: Number, default: 0 },
      dealTitle:  { type: String, default: "" },
      expiresAt:  { type: Date, default: null },
    },

    // ── Product Condition ──────────────────────────────────────────────────
    // null means the vendor did not specify a condition (not the same as "new")
    condition: {
      type:    String,
      enum:    ["new", "used", null],
      default: null,
    },

    // ── Warranty ───────────────────────────────────────────────────────────
    // null means the vendor did not specify warranty info (not the same as no warranty)
    hasWarranty: {
      type:    Boolean,
      default: null,
    },
    warrantyPeriod: {
      type:    String,
      default: "",
    },
    warrantyDetails: {
      type:    String,
      default: "",
    },

    // ── Size ───────────────────────────────────────────────────────────────
    // null means the vendor did not specify size info
    hasSize: {
      type:    Boolean,
      default: null,
    },
    sizes: {
      type:    [String],
      default: [],
    },

    // ── Admin Moderation ──────────────────────────────────────────────────
    // "published" = active & visible, "unpublished" = hidden by admin, "deleted" = soft-deleted
    adminStatus: {
      type:    String,
      enum:    ["published", "unpublished", "deleted"],
      default: "published",
    },
    unpublishedBy:     { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    unpublishedReason: { type: String, default: "" },
    unpublishedAt:     { type: Date },
    republishedBy:     { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    republishedAt:     { type: Date },
    isDeleted:         { type: Boolean, default: false },
    deletedBy:         { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    deletedAt:         { type: Date },
    restoredBy:        { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    restoredAt:        { type: Date },
    // Platform-only overrides
    adminCategory:     { type: String, default: "" },
    adminBrand:        { type: String, default: "" },
    adminTags:         { type: [String], default: [] },
    // Sales tracking
    salesCount:        { type: Number, default: 0, min: 0 },
    viewCount:         { type: Number, default: 0, min: 0 },

    // ── Public URL slug ────────────────────────────────────────────────────
    // Clean, human-readable public identifier: "jbl-flip-7"
    // Generated automatically from product name on first save.
    // Unique sparse index so existing products without a slug don't conflict.
    slug: {
      type:    String,
      default: null,
      trim:    true,
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// ── Pre-save hook: keep legacy fields in sync automatically ────────────────
ProductSchema.pre("save", async function (next) {
  // name → title
  if (this.name && this.name !== this.title) {
    this.title = this.name;
  } else if (this.title && !this.name) {
    this.name = this.title;
  }

  // images[0] → image (primary image for shop tiles)
  if (this.images && this.images.length > 0) {
    this.image = this.images[0];
  } else if (this.image && (!this.images || this.images.length === 0)) {
    this.images = [this.image];
  }

  // stock → totalStock
  if (this.stock !== undefined && this.stock !== this.totalStock) {
    this.totalStock = this.stock;
  } else if (this.totalStock !== undefined && this.stock === undefined) {
    this.stock = this.totalStock;
  }

  // ── Auto-generate slug on first save (never overwrite an existing slug) ──
  if (!this.slug) {
    const sourceName = this.name || this.title;
    if (sourceName) {
      this.slug = await generateUniqueSlug(sourceName, this._id);
    }
  }

  next();
});

// ── Also sync on findOneAndUpdate / updateMany operations ─────────────────
ProductSchema.pre("findOneAndUpdate", function (next) {
  const update = this.getUpdate();
  if (!update) return next();

  if (update.name) update.title = update.name;
  if (update.title && !update.name) update.name = update.title;

  if (update.images && update.images.length > 0) {
    update.image = update.images[0];
  }

  if (update.stock !== undefined) update.totalStock = update.stock;
  if (update.totalStock !== undefined && update.stock === undefined) {
    update.stock = update.totalStock;
  }

  next();
});

// ── Indexes ────────────────────────────────────────────────────────────────
ProductSchema.index({ storeId: 1, status: 1 });
ProductSchema.index({ category: 1, status: 1 });
ProductSchema.index({ adminStatus: 1, isDeleted: 1 });
ProductSchema.index({ name: "text", title: "text", description: "text" });
// Unique sparse — allows many null slugs (legacy products), but enforces
// uniqueness once a slug is assigned.
ProductSchema.index({ slug: 1 }, { unique: true, sparse: true });

// ── Virtuals ───────────────────────────────────────────────────────────────
ProductSchema.virtual("isOnSale").get(function () {
  return this.salePrice > 0 && this.salePrice < this.price;
});

ProductSchema.virtual("finalPrice").get(function () {
  return this.isOnSale ? this.salePrice : this.price;
});

// ── Display name (whichever is set) ───────────────────────────────────────
ProductSchema.virtual("displayName").get(function () {
  return this.name || this.title || "Unnamed Product";
});

// True only while the deal is active AND not expired
ProductSchema.virtual("isSuperDealActive").get(function () {
  if (!this.superDeal?.isActive) return false;
  if (!this.superDeal?.expiresAt) return false;
  return new Date(this.superDeal.expiresAt) > new Date();
});

// ── Primary image (whichever is set) ─────────────────────────────────────
ProductSchema.virtual("primaryImage").get(function () {
  if (this.images && this.images.length > 0) return this.images[0];
  return this.image || "";
});

module.exports = mongoose.model("Product", ProductSchema);
module.exports.generateUniqueSlug = generateUniqueSlug;
