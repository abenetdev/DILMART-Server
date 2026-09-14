const express = require("express");
const { createAuthLimiter, getRateLimitStatus } = require("../../middleware/rateLimiter");
const { ipKeyGenerator } = require("express-rate-limit");
const {
  registerUser, verifyOtp, resendOtp,
  loginUser, logoutUser,
  updateProfile, changePassword,
  forgotPassword, resetPassword,
} = require("../../controllers/auth/auth-controller");
const { googleAuth }      = require("../../controllers/auth/google-auth-controller");
const { userMiddleware }  = require("../../middleware/auth-middleware");
const router = express.Router();

// ── Rate-limited auth endpoints — each has its own independent limiter ────
router.post("/register",        createAuthLimiter("register"),        registerUser);
router.post("/verify-otp",      createAuthLimiter("verify-otp"),      verifyOtp);
router.post("/resend-otp",      createAuthLimiter("resend-otp"),      resendOtp);
router.post("/login",           createAuthLimiter("login"),           loginUser);
router.post("/google",          createAuthLimiter("google"),          googleAuth);
router.post("/forgot-password", createAuthLimiter("forgot-password"), forgotPassword);
router.post("/reset-password",  createAuthLimiter("reset-password"),  resetPassword);

// ── GET /api/auth/rate-limit-status?action=<name> ─────────────────────────
// Read-only. Returns the current rate-limit state for one auth action
// scoped to the caller's IP. Does NOT consume a request slot.
//
// Valid actions: login | register | google | forgot-password |
//               reset-password | resend-otp | verify-otp
//
// When available: { limited: false, remainingSeconds: 0 }
// When limited:   { limited: true,  remainingSeconds: 597 }
//
// remainingSeconds is always calculated server-side. The frontend must
// only display this value — never calculate it from client-side timestamps.
router.get("/rate-limit-status", (req, res) => {
  const VALID_ACTIONS = new Set([
    "login", "register", "google",
    "forgot-password", "reset-password",
    "resend-otp", "verify-otp",
  ]);

  const { action } = req.query;
  if (!action || !VALID_ACTIONS.has(action)) {
    return res.status(400).json({
      success: false,
      message: "Provide a valid ?action= query parameter",
    });
  }

  const status = getRateLimitStatus(action, ipKeyGenerator(req));
  return res.json({
    success:          true,
    limited:          status.limited,
    remainingSeconds: status.remainingSeconds,
  });
});

router.post("/logout", logoutUser);

// ── Dev-only: test Resend email without creating an account ───────────────
if (process.env.NODE_ENV !== "production") {
  router.post("/test-email", async (req, res) => {
    const { sendOtpEmail } = require("../../helpers/emailService");
    const { to } = req.body;
    if (!to) return res.status(400).json({ success: false, message: "Provide a 'to' email in the request body" });
    try {
      await sendOtpEmail(to, "123456", "Test User");
      res.json({ success: true, message: `Test OTP email sent to ${to}` });
    } catch (err) {
      res.status(500).json({ success: false, message: err.message, details: err });
    }
  });
}

router.get("/check-auth", userMiddleware, async (req, res) => {
  try {
    const jwt        = require("jsonwebtoken");
    const User       = require("../../models/User");
    const JWT_SECRET = process.env.JWT_SECRET;

    const dbUser = await User.findById(req.user.id)
      .select("role userName email")
      .lean();

    const role     = dbUser?.role     || req.user.role;
    const userName = dbUser?.userName || req.user.userName;
    const email    = dbUser?.email    || req.user.email;

    const token = jwt.sign(
      { id: req.user.id, role, email, userName, tokenVersion: req.user.tokenVersion ?? 0 },
      JWT_SECRET,
      { expiresIn: "7d" }
    );

    const isProduction = process.env.NODE_ENV === "production";
    res.cookie("token", token, {
      httpOnly: true,
      secure:   isProduction,
      sameSite: isProduction ? "none" : "lax",
      maxAge:   7 * 24 * 60 * 60 * 1000,
    });

    res.status(200).json({
      success: true,
      message: "Authenticated user!",
      token,
      user: { id: req.user.id, role, email, userName },
    });
  } catch (e) {
    console.error("check-auth:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

router.put("/profile",         userMiddleware, updateProfile);
router.put("/change-password", userMiddleware, changePassword);

module.exports = router;
