const mongoose = require("mongoose");

const UserSchema = new mongoose.Schema({
  userName: { type: String, required: true, unique: true },
  email:    { type: String, required: true, unique: true },
  // password is NOT required — Google-only accounts have no password
  password: { type: String, default: null },

  role: {
    type: String,
    enum: ["user", "vendor", "admin"],
    default: "user",
  },

  accountStatus: {
    type: String,
    enum: ["active", "deactivated", "deleted"],
    default: "active",
  },

  mustChangePassword: { type: Boolean, default: false },

  phone: { type: String, default: "" },

  tokenVersion: { type: Number, default: 0 },

  sellerStatus: {
    type: String,
    enum: ["pending", "active", "rejected", null],
    default: null,
  },

  // ── Email/OTP verification ─────────────────────────────────────────────
  isEmailVerified: { type: Boolean, default: false },
  otp:             { type: String,  default: null },
  otpExpiresAt:    { type: Date,    default: null },

  // ── Google OAuth fields ────────────────────────────────────────────────
  googleId:     { type: String, default: null, index: true, sparse: true },
  avatar:       { type: String, default: null },   // Google profile picture URL
  authProvider: {
    type:    String,
    enum:    ["local", "google"],
    default: "local",
  },

  // ── Password reset OTP (separate from email-verification OTP) ─────────
  // Uses distinct fields so an in-flight email-verification OTP is never
  // accidentally consumed by a password reset (and vice versa).
  pwResetOtp:          { type: String,  default: null },
  pwResetOtpExpiresAt: { type: Date,    default: null },
  pwResetOtpUsed:      { type: Boolean, default: false },

}, { timestamps: true });

module.exports = mongoose.model("User", UserSchema);
