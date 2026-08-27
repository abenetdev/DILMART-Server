const bcrypt = require("bcryptjs");
const jwt    = require("jsonwebtoken");
const User   = require("../../models/User");
const { sendOtpEmail, sendPasswordResetEmail } = require("../../helpers/emailService");

const JWT_SECRET = process.env.JWT_SECRET || "CLIENT_SECRET_KEY";
const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes

// ── Helper: generate a 6-digit OTP ────────────────────────────────────────
function generateOtp() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

// ── POST /api/auth/register ────────────────────────────────────────────────
const registerUser = async (req, res) => {
  const { userName, email, password } = req.body;
  try {
    const existing = await User.findOne({ email });

    if (existing && existing.isEmailVerified) {
      return res.json({ success: false, message: "User already exists with this email" });
    }

    const otp         = generateOtp();
    const otpExpiresAt = new Date(Date.now() + OTP_TTL_MS);
    const hashPassword = await bcrypt.hash(password, 12);

    if (existing && !existing.isEmailVerified) {
      // Re-use the unverified account — refresh OTP and credentials
      existing.userName   = userName;
      existing.password   = hashPassword;
      existing.otp        = otp;
      existing.otpExpiresAt = otpExpiresAt;
      await existing.save();
    } else {
      const newUser = new User({
        userName, email,
        password:     hashPassword,
        isEmailVerified: false,
        otp,
        otpExpiresAt,
      });
      await newUser.save();
    }

    // Send OTP email — if it fails, tell the user instead of silently swallowing it
    try {
      await sendOtpEmail(email, otp, userName);
    } catch (emailErr) {
      console.error("OTP email failed:", emailErr);
      
      // Provide more specific error guidance
      let userMessage = "Account created but we couldn't send the verification email.";
      
      if (emailErr.message?.includes("onboarding@resend.dev")) {
        userMessage += " The sandbox email domain (onboarding@resend.dev) can only send to your own verified email address during testing. Please verify your domain in Resend or use your verified email.";
      } else if (emailErr.message?.includes("API key")) {
        userMessage += " Email service configuration issue. Please contact support.";
      } else {
        userMessage += ` Error: ${emailErr.message || "Unknown error"}. Please try again or contact support.`;
      }
      
      return res.status(500).json({
        success: false,
        message: userMessage,
      });
    }

    return res.status(200).json({
      success: true,
      message: "OTP sent to your email address",
      email,
    });
  } catch (e) {
    console.error("registerUser:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── POST /api/auth/verify-otp ──────────────────────────────────────────────
const verifyOtp = async (req, res) => {
  const { email, otp } = req.body;
  try {
    const user = await User.findOne({ email });

    if (!user) {
      return res.status(404).json({ success: false, message: "Account not found" });
    }
    if (user.isEmailVerified) {
      return res.status(400).json({ success: false, message: "Email already verified" });
    }
    if (!user.otp || !user.otpExpiresAt) {
      return res.status(400).json({ success: false, message: "No pending verification. Please register again." });
    }
    if (new Date() > user.otpExpiresAt) {
      return res.status(400).json({ success: false, message: "OTP has expired. Please request a new one." });
    }
    if (user.otp !== otp.trim()) {
      return res.status(400).json({ success: false, message: "Incorrect code. Please try again." });
    }

    // Mark verified, clear OTP
    user.isEmailVerified = true;
    user.otp             = null;
    user.otpExpiresAt    = null;
    await user.save();

    return res.status(200).json({ success: true, message: "Email verified successfully! You can now sign in." });
  } catch (e) {
    console.error("verifyOtp:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── POST /api/auth/resend-otp ──────────────────────────────────────────────
const resendOtp = async (req, res) => {
  const { email } = req.body;
  try {
    const user = await User.findOne({ email });

    if (!user) {
      return res.status(404).json({ success: false, message: "Account not found" });
    }
    if (user.isEmailVerified) {
      return res.status(400).json({ success: false, message: "Email is already verified" });
    }

    const otp          = generateOtp();
    user.otp           = otp;
    user.otpExpiresAt  = new Date(Date.now() + OTP_TTL_MS);
    await user.save();

    try {
      await sendOtpEmail(email, otp, user.userName);
    } catch (emailErr) {
      console.error("OTP resend email failed:", emailErr.message);
      return res.status(500).json({
        success: false,
        message: "Couldn't send the verification email. Please check your email address or try again later.",
      });
    }

    return res.status(200).json({ success: true, message: "New OTP sent to your email" });
  } catch (e) {
    console.error("resendOtp:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── POST /api/auth/login ───────────────────────────────────────────────────
const loginUser = async (req, res) => {
  const { email, password } = req.body;
  try {
    const checkUser = await User.findOne({ email });
    if (!checkUser) {
      return res.json({ success: false, message: "User doesn't exist. Please register first." });
    }

    const checkPasswordMatch = await bcrypt.compare(password, checkUser.password);
    if (!checkPasswordMatch) {
      return res.json({ success: false, message: "Incorrect email or password" });
    }

    if (checkUser.accountStatus === "deleted") {
      return res.json({ success: false, message: "This account has been removed." });
    }
    if (checkUser.accountStatus === "deactivated") {
      return res.json({ success: false, message: "Your account has been deactivated. Please contact support." });
    }

    // Block unverified accounts — send them to the OTP page
    if (!checkUser.isEmailVerified) {
      return res.json({
        success: false,
        requiresVerification: true,
        email: checkUser.email,
        message: "Please verify your email before signing in.",
      });
    }

    const userId = checkUser._id.toString();
    const token  = jwt.sign(
      {
        id:           userId,
        role:         checkUser.role,
        email:        checkUser.email,
        userName:     checkUser.userName,
        tokenVersion: checkUser.tokenVersion ?? 0,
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
    }).json({
      success: true,
      message: "Logged in successfully",
      // Return token in body so clients that can't use cross-site cookies
      // (e.g. Chrome incognito) can store it in localStorage instead
      token,
      user: { email: checkUser.email, role: checkUser.role, id: userId, userName: checkUser.userName },
    });
  } catch (e) {
    console.error("loginUser:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── POST /api/auth/logout ──────────────────────────────────────────────────
const logoutUser = (req, res) => {
  const isProduction = process.env.NODE_ENV === "production";
  // Must pass the same options used when setting the cookie,
  // otherwise the browser ignores the clear instruction
  res.clearCookie("token", {
    httpOnly: true,
    secure:   isProduction,
    sameSite: isProduction ? "none" : "lax",
    path:     "/",
  }).json({ success: true, message: "Logged out successfully!" });
};

// ── Auth middleware ────────────────────────────────────────────────────────
const authMiddleware = async (req, res, next) => {
  // Read token from Authorization header first (works in all browsers + incognito),
  // fall back to httpOnly cookie for backward compatibility
  const authHeader = req.headers["authorization"];
  const token = (authHeader && authHeader.startsWith("Bearer "))
    ? authHeader.slice(7)
    : req.cookies.token;

  if (!token) return res.status(401).json({ success: false, message: "Unauthorised user!" });
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const userId  = decoded.id || decoded._id;

    // Validate against DB: catches suspended accounts, force-logouts, and role changes
    // We also fetch `role` so promotions (user → vendor) and demotions are picked up
    // without requiring a logout/login cycle.
    const user = await User.findById(userId).select("accountStatus tokenVersion role").lean();
    if (!user) {
      return res.status(401).json({ success: false, message: "Unauthorised user!" });
    }
    if (user.accountStatus === "deactivated" || user.accountStatus === "deleted") {
      return res.status(401).json({ success: false, message: "Your account has been suspended." });
    }
    // Token version mismatch → session was invalidated (force logout or password reset)
    if ((decoded.tokenVersion ?? 0) !== (user.tokenVersion ?? 0)) {
      return res.status(401).json({ success: false, message: "Session expired. Please log in again." });
    }

    // Always use the DB role as the source of truth — overrides whatever is in the JWT.
    // This ensures vendor promotions and role changes are reflected immediately
    // on the next request without requiring a logout/login cycle.
    req.user = { ...decoded, id: userId ? userId.toString() : undefined, role: user.role };
    next();
  } catch {
    res.status(401).json({ success: false, message: "Unauthorised user!" });
  }
};

const adminMiddleware = async (req, res, next) => {
  const authHeader = req.headers["authorization"];
  const token = (authHeader && authHeader.startsWith("Bearer "))
    ? authHeader.slice(7)
    : req.cookies.token;

  if (!token) return res.status(401).json({ success: false, message: "Unauthorised user!" });
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (decoded.role !== "admin") {
      return res.status(403).json({ success: false, message: "Admin access required" });
    }
    const userId = decoded.id || decoded._id;
    req.user = { ...decoded, id: userId ? userId.toString() : undefined };
    next();
  } catch {
    res.status(401).json({ success: false, message: "Unauthorised user!" });
  }
};

// ── PUT /api/auth/profile ──────────────────────────────────────────────────
const updateProfile = async (req, res) => {
  try {
    const userId = req.user.id;
    const { userName, email } = req.body;

    if (!userName?.trim() || !email?.trim()) {
      return res.status(400).json({ success: false, message: "Name and email are required" });
    }

    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ success: false, message: "User not found" });

    const emailTaken = await User.findOne({ email: email.trim().toLowerCase(), _id: { $ne: userId } });
    if (emailTaken) return res.status(400).json({ success: false, message: "Email is already in use" });

    user.userName = userName.trim();
    user.email    = email.trim().toLowerCase();
    await user.save();

    const token = jwt.sign(
      { id: user._id.toString(), role: user.role, email: user.email, userName: user.userName },
      JWT_SECRET,
      { expiresIn: "60m" }
    );

    const isProduction = process.env.NODE_ENV === "production";
    res.cookie("token", token, {
      httpOnly: true, secure: isProduction, sameSite: isProduction ? "none" : "lax",
      maxAge: 60 * 60 * 1000,
    }).json({ success: true, message: "Profile updated successfully", token, user: { id: user._id.toString(), email: user.email, role: user.role, userName: user.userName } });
  } catch (e) {
    console.error("updateProfile:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── PUT /api/auth/change-password ──────────────────────────────────────────
const changePassword = async (req, res) => {
  try {
    const userId = req.user.id;
    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword || newPassword.length < 6) {
      return res.status(400).json({ success: false, message: "Current password required. New password must be at least 6 characters." });
    }

    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ success: false, message: "User not found" });

    const match = await bcrypt.compare(currentPassword, user.password);
    if (!match) return res.status(400).json({ success: false, message: "Current password is incorrect" });

    user.password = await bcrypt.hash(newPassword, 12);
    await user.save();

    res.status(200).json({ success: true, message: "Password changed successfully" });
  } catch (e) {
    console.error("changePassword:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── POST /api/auth/forgot-password ────────────────────────────────────────
// Sends a password-reset OTP to the given email.
// Response is ALWAYS success=true to prevent account enumeration.
const forgotPassword = async (req, res) => {
  const { email } = req.body;

  if (!email || typeof email !== "string") {
    return res.status(400).json({ success: false, message: "Email is required" });
  }

  try {
    const user = await User.findOne({ email: email.trim().toLowerCase() });

    // We respond with success regardless of whether the account exists —
    // this prevents leaking whether an email is registered (enumeration defence).
    if (!user || user.accountStatus === "deleted") {
      return res.status(200).json({
        success: true,
        message: "If an account with that email exists, a reset code has been sent.",
      });
    }

    // Google-only accounts have no password — cannot reset via email OTP.
    if (user.authProvider === "google" && !user.password) {
      // Still return the same generic message to avoid enumeration.
      return res.status(200).json({
        success: true,
        message: "If an account with that email exists, a reset code has been sent.",
      });
    }

    const otp = generateOtp();
    user.pwResetOtp          = otp;
    user.pwResetOtpExpiresAt = new Date(Date.now() + OTP_TTL_MS);
    user.pwResetOtpUsed      = false;
    await user.save();

    try {
      await sendPasswordResetEmail(email.trim(), otp, user.userName);
    } catch (emailErr) {
      console.error("Password reset email failed:", emailErr);
      return res.status(500).json({
        success: false,
        message: "Could not send reset code. Please try again.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "If an account with that email exists, a reset code has been sent.",
    });
  } catch (e) {
    console.error("forgotPassword:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── POST /api/auth/reset-password ─────────────────────────────────────────
// Step 1 (verifyOnly=true)  — validate the OTP, return a short-lived token
// Step 2 (verifyOnly=false) — validate OTP again + update password
const resetPassword = async (req, res) => {
  const { email, otp, newPassword, verifyOnly = false } = req.body;

  if (!email || !otp) {
    return res.status(400).json({ success: false, message: "Email and OTP are required" });
  }

  try {
    const user = await User.findOne({ email: email.trim().toLowerCase() });

    // Generic message to prevent enumeration
    if (!user) {
      return res.status(400).json({ success: false, message: "Invalid or expired reset code" });
    }

    if (!user.pwResetOtp || !user.pwResetOtpExpiresAt) {
      return res.status(400).json({ success: false, message: "No password reset was requested. Please start over." });
    }
    if (user.pwResetOtpUsed) {
      return res.status(400).json({ success: false, message: "This reset code has already been used. Please request a new one." });
    }
    if (new Date() > user.pwResetOtpExpiresAt) {
      return res.status(400).json({ success: false, message: "Reset code has expired. Please request a new one." });
    }
    if (user.pwResetOtp !== otp.trim()) {
      return res.status(400).json({ success: false, message: "Incorrect code. Please try again." });
    }

    // ── OTP is valid ──────────────────────────────────────────────────────

    if (verifyOnly) {
      // Just confirm the OTP is correct — frontend advances to password step.
      // Do NOT mark as used yet; the actual reset still needs to happen.
      return res.status(200).json({
        success: true,
        message: "Code verified. You may now set a new password.",
      });
    }

    // ── Full reset ────────────────────────────────────────────────────────
    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({
        success: false,
        message: "New password must be at least 6 characters",
      });
    }

    user.password            = await bcrypt.hash(newPassword, 12);
    user.pwResetOtp          = null;
    user.pwResetOtpExpiresAt = null;
    user.pwResetOtpUsed      = true;
    // Increment tokenVersion to invalidate all existing sessions for this user
    user.tokenVersion        = (user.tokenVersion || 0) + 1;
    await user.save();

    return res.status(200).json({
      success: true,
      message: "Password reset successfully. Please sign in with your new password.",
    });
  } catch (e) {
    console.error("resetPassword:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

module.exports = {
  registerUser, verifyOtp, resendOtp,
  loginUser, logoutUser,
  authMiddleware, adminMiddleware,
  updateProfile, changePassword,
  forgotPassword, resetPassword,
};
