const express = require("express");
const { authRateLimiter } = require("../../middleware/rateLimiter");
const {
  registerUser, verifyOtp, resendOtp,
  loginUser, logoutUser,
  authMiddleware,
  updateProfile, changePassword,
} = require("../../controllers/auth/auth-controller");

const router = express.Router();

router.post("/register",    authRateLimiter, registerUser);
router.post("/verify-otp",  authRateLimiter, verifyOtp);
router.post("/resend-otp",  authRateLimiter, resendOtp);
router.post("/login",       authRateLimiter, loginUser);
router.post("/logout",      logoutUser);
router.get("/check-auth",   authMiddleware, (req, res) => {
  res.status(200).json({ success: true, message: "Authenticated user!", user: req.user });
});
router.put("/profile",         authMiddleware, updateProfile);
router.put("/change-password", authMiddleware, changePassword);

module.exports = router;
