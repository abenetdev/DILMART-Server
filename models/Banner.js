const mongoose = require("mongoose");

const BannerSchema = new mongoose.Schema(
  {
    title:        { type: String, default: "" },
    subtitle:     { type: String, default: "" },
    badge:        { type: String, default: "" },
    buttonText:   { type: String, default: "" },
    buttonLink:   { type: String, default: "" },
    desktopImage: { type: String, required: true },
    mobileImage:  { type: String, default: "" },
    order:        { type: Number, default: 0 },
    isActive:     { type: Boolean, default: true },
  },
  { timestamps: true }
);

BannerSchema.index({ isActive: 1, order: 1 });

module.exports = mongoose.model("Banner", BannerSchema);
