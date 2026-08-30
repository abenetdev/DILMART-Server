const express = require("express");
const { authRateLimiter } = require("../../middleware/rateLimiter");
const {
  registerUser, verifyOtp, resendOtp,
  loginUser, logoutUser,
  updateProfile, changePassword,
  forgotPassword, resetPassword,
} = require("../../controllers/auth/auth-controller");
const { googleAuth } = require("../../controllers/auth/google-auth-controller");
const {userMiddleware} = require("../../middleware/auth-middleware")
const router = express.Router();

router.post("/register",        authRateLimiter, registerUser);
router.post("/verify-otp",      authRateLimiter, verifyOtp);
router.post("/resend-otp",      authRateLimiter, resendOtp);
router.post("/login",           authRateLimiter, loginUser);
router.post("/google",          authRateLimiter, googleAuth);
router.post("/forgot-password", authRateLimiter, forgotPassword);
router.post("/reset-password",  authRateLimiter, resetPassword);
router.post("/logout",          logoutUser);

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
    const JWT_SECRET = process.env.JWT_SECRET || "CLIENT_SECRET_KEY";

    // userMiddleware already fetched and attached the DB role to req.user.role.
    // We also fetch userName here in case it was updated since the JWT was issued.
    const dbUser = await User.findById(req.user.id)
      .select("role userName email")
      .lean();

    const role     = dbUser?.role     || req.user.role;
    const userName = dbUser?.userName || req.user.userName;
    const email    = dbUser?.email    || req.user.email;

    const token = jwt.sign(
      {
        id:           req.user.id,
        role,
        email,
        userName,
        tokenVersion: req.user.tokenVersion ?? 0,
      },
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

router.put("/profile",          userMiddleware, updateProfile);
router.put("/change-password",  userMiddleware, changePassword);

module.exports = router;
