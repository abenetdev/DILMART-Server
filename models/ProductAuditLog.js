const mongoose = require("mongoose");

// ── Product Audit Log ──────────────────────────────────────────────────────
// Tracks all admin actions on products
const ProductAuditLogSchema = new mongoose.Schema(
  {
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
      index: true,
    },
    adminId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    adminName: {
      type: String,
      default: "",
    },
    action: {
      type: String,
      enum: [
        "UNPUBLISH",
        "REPUBLISH",
        "SOFT_DELETE",
        "RESTORE",
        "EDIT_CATEGORY",
        "EDIT_BRAND",
        "EDIT_TAGS",
        "BULK_UNPUBLISH",
        "BULK_REPUBLISH",
        "BULK_DELETE",
        "BULK_RESTORE",
      ],
      required: true,
    },
    reason: {
      type: String,
      default: "",
    },
    // Store previous values for audit trail
    previousValues: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    newValues: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true,
  }
);

ProductAuditLogSchema.index({ productId: 1, createdAt: -1 });
ProductAuditLogSchema.index({ adminId: 1, createdAt: -1 });
ProductAuditLogSchema.index({ action: 1, createdAt: -1 });

module.exports = mongoose.model("ProductAuditLog", ProductAuditLogSchema);
