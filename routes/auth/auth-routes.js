const express = require("express");
const { authRateLimiter } = require("../../middleware/rateLimiter");
const {
  registerUser, verifyOtp, resendOtp,
  loginUser, logoutUser,
  authMiddleware,
  updateProfile, changePassword,
  forgotPassword, resetPassword,
} = require("../../controllers/auth/auth-controller");
const { googleAuth } = require("../../controllers/auth/google-auth-controller");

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

router.get("/check-auth", authMiddleware, (req, res) => {
  const jwt        = require("jsonwebtoken");
  const JWT_SECRET = process.env.JWT_SECRET || "CLIENT_SECRET_KEY";
  const token = jwt.sign(
    {
      id:           req.user.id,
      role:         req.user.role,
      email:        req.user.email,
      userName:     req.user.userName,
      tokenVersion: req.user.tokenVersion ?? 0,
    },
    JWT_SECRET,
    { expiresIn: "7d" }
  );
  res.status(200).json({ success: true, message: "Authenticated user!", token, user: req.user });
});

router.put("/profile",          authMiddleware, updateProfile);
router.put("/change-password",  authMiddleware, changePassword);

module.exports = router;
