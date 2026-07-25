const mongoose = require("mongoose");

const UserSchema = new mongoose.Schema({
  userName: { type: String, required: true, unique: true },
  email:    { type: String, required: true, unique: true },
  password: { type: String, required: true },
  role: {
    type: String,
    enum: ["user", "vendor", "admin"],
    default: "user",
  },
  // Vendor account status (active by default)
  accountStatus: {
    type: String,
    enum: ["active", "deactivated", "deleted"],
    default: "active",
  },
  // Force password change on next login
  mustChangePassword: {
    type: Boolean,
    default: false,
  },
  // Incremented on suspend or force-logout to immediately invalidate issued JWTs
  tokenVersion: {
    type: Number,
    default: 0,
  },
  // Seller onboarding status
  sellerStatus: {
    type: String,
    enum: ["pending", "active", "rejected", null],
    default: null,
  },

  // Email verification via OTP
  isEmailVerified: { type: Boolean, default: false },
  otp:             { type: String,  default: null },
  otpExpiresAt:    { type: Date,    default: null },
}, { timestamps: true });

module.exports = mongoose.model("User", UserSchema);
