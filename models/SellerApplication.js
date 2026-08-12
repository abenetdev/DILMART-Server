const mongoose = require("mongoose");

const SellerApplicationSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true, // one application per user
    },
    storeName:        { type: String, required: true, trim: true },
    storeDescription: { type: String, default: "" },
    storeLocation:    { type: String, default: "" },   // physical location
    category:         { type: String, default: "other" }, // business category
    phone:            { type: String, default: "" },

    // Vendor email — may differ from the user's account email
    vendorEmail:      { type: String, default: "" },

    // Business licence / registration document (uploaded to Cloudinary)
    licenceDocumentUrl:      { type: String, default: "" },
    licenceDocumentPublicId: { type: String, default: "" },

    status: {
      type: String,
      enum: ["pending", "approved", "rejected"],
      default: "pending",
    },
    adminNote:   { type: String, default: "" },
    reviewedAt:  { type: Date },
    reviewedBy:  { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

SellerApplicationSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model("SellerApplication", SellerApplicationSchema);
