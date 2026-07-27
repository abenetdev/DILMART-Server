const express = require("express");
const bcrypt  = require("bcryptjs");
const jwt     = require("jsonwebtoken");
const User    = require("../../models/User");
const { authRateLimiter } = require("../../middleware/rateLimiter");
const { adminMiddleware } = require("../../controllers/auth/auth-controller");

const JWT_SECRET = process.env.JWT_SECRET || "CLIENT_SECRET_KEY";
const router     = express.Router();

// POST /api/admin/auth/login
// Only accepts accounts with role === "admin"
router.post("/login", authRateLimiter, async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ success: false, message: "Email and password are required" });
  }

  try {
    const user = await User.findOne({ email: email.trim().toLowerCase() });

    // Generic message — don't leak whether the email exists
    const INVALID = "Invalid credentials";

    if (!user)                              return res.json({ success: false, message: INVALID });
    if (user.role !== "admin")              return res.json({ success: false, message: INVALID });
    if (user.accountStatus === "deleted")   return res.json({ success: false, message: "Account removed" });
    if (user.accountStatus === "deactivated") return res.json({ success: false, message: "Account deactivated" });

    const match = await bcrypt.compare(password, user.password);
    if (!match) return res.json({ success: false, message: INVALID });

    const token = jwt.sign(
      {
        id:           user._id.toString(),
        role:         user.role,
        email:        user.email,
        userName:     user.userName,
        tokenVersion: user.tokenVersion ?? 0,
      },
      JWT_SECRET,
      { expiresIn: "8h" }
    );

    const isProduction = process.env.NODE_ENV === "production";
    res.cookie("token", token, {
      httpOnly: true,
      secure:   isProduction,
      sameSite: isProduction ? "none" : "lax",
      maxAge:   8 * 60 * 60 * 1000, // 8 hours — shorter session for admin
    }).json({
      success: true,
      message: "Signed in successfully",
      token,
      user: { email: user.email, role: user.role, id: user._id.toString(), userName: user.userName },
    });
  } catch (e) {
    console.error("admin login:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// ── GET /api/admin/auth/profile ───────────────────────────────────────────
router.get("/profile", adminMiddleware, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select("-password -otp -otpExpiresAt").lean();
    if (!user) return res.status(404).json({ success: false, message: "Admin not found" });
    res.json({
      success: true,
      data: {
        id:        user._id.toString(),
        userName:  user.userName,
        email:     user.email,
        role:      user.role,
        createdAt: user.createdAt,
      },
    });
  } catch (e) {
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// ── PATCH /api/admin/auth/profile ─────────────────────────────────────────
router.patch("/profile", adminMiddleware, async (req, res) => {
  try {
    const { userName, email } = req.body;

    if (!userName?.trim() && !email?.trim()) {
      return res.status(400).json({ success: false, message: "Provide at least one field to update" });
    }

    const admin = await User.findById(req.user.id);
    if (!admin) return res.status(404).json({ success: false, message: "Admin not found" });

    if (userName?.trim()) {
      const taken = await User.findOne({ userName: userName.trim(), _id: { $ne: admin._id } });
      if (taken) return res.status(400).json({ success: false, message: "Username is already taken" });
      admin.userName = userName.trim();
    }

    if (email?.trim()) {
      const normalized = email.trim().toLowerCase();
      const taken = await User.findOne({ email: normalized, _id: { $ne: admin._id } });
      if (taken) return res.status(400).json({ success: false, message: "Email is already in use" });
      admin.email = normalized;
    }

    await admin.save();

    // Re-issue cookie with updated claims
    const token = jwt.sign(
      {
        id:           admin._id.toString(),
        role:         admin.role,
        email:        admin.email,
        userName:     admin.userName,
        tokenVersion: admin.tokenVersion ?? 0,
      },
      JWT_SECRET,
      { expiresIn: "8h" }
    );

    const isProduction = process.env.NODE_ENV === "production";
    res.cookie("token", token, {
      httpOnly: true,
      secure:   isProduction,
      sameSite: isProduction ? "none" : "lax",
      maxAge:   8 * 60 * 60 * 1000,
    }).json({
      success: true,
      message: "Profile updated successfully",
      user: { id: admin._id.toString(), email: admin.email, role: admin.role, userName: admin.userName },
    });
  } catch (e) {
    console.error("admin profile update:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// ── PATCH /api/admin/auth/change-password ─────────────────────────────────
router.patch("/change-password", adminMiddleware, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ success: false, message: "Both current and new password are required" });
    }
    if (newPassword.length < 8) {
      return res.status(400).json({ success: false, message: "New password must be at least 8 characters" });
    }
    if (currentPassword === newPassword) {
      return res.status(400).json({ success: false, message: "New password must differ from current password" });
    }

    const admin = await User.findById(req.user.id);
    if (!admin) return res.status(404).json({ success: false, message: "Admin not found" });

    const match = await bcrypt.compare(currentPassword, admin.password);
    if (!match) return res.status(400).json({ success: false, message: "Current password is incorrect" });

    admin.password = await bcrypt.hash(newPassword, 12);
    // Bump tokenVersion so other sessions are invalidated after a password change
    admin.tokenVersion = (admin.tokenVersion ?? 0) + 1;
    await admin.save();

    // Re-issue cookie with new tokenVersion
    const token = jwt.sign(
      {
        id:           admin._id.toString(),
        role:         admin.role,
        email:        admin.email,
        userName:     admin.userName,
        tokenVersion: admin.tokenVersion,
      },
      JWT_SECRET,
      { expiresIn: "8h" }
    );

    const isProduction = process.env.NODE_ENV === "production";
    res.cookie("token", token, {
      httpOnly: true,
      secure:   isProduction,
      sameSite: isProduction ? "none" : "lax",
      maxAge:   8 * 60 * 60 * 1000,
    }).json({ success: true, message: "Password changed successfully" });
  } catch (e) {
    console.error("admin change-password:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

module.exports = router;
