const mongoose = require("mongoose");

const BrandSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    // URL-safe identifier stored in product.brand
    slug: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true,
    },
    description: {
      type: String,
      default: "",
    },
    // Logo / image stored on Cloudinary
    image: {
      type: String,
      default: "",
    },
    imagePublicId: {
      type: String,
      default: "",
    },
    // Lower number = shown first
    displayOrder: {
      type: Number,
      default: 0,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  { timestamps: true }
);

BrandSchema.index({ slug: 1 }, { unique: true });
BrandSchema.index({ isActive: 1, displayOrder: 1 });

module.exports = mongoose.model("Brand", BrandSchema);
