const express    = require("express");
const bcrypt     = require("bcryptjs");
const jwt        = require("jsonwebtoken");
const User       = require("../../models/User");
const { createAuthLimiter, getRateLimitStatus, clearRateLimit } = require("../../middleware/rateLimiter");
const { adminMiddleware } = require("../../middleware/auth-middleware");
const { sendAdminOtpEmail } = require("../../helpers/emailService");
const { ipKeyGenerator }    = require("express-rate-limit");

const JWT_SECRET    = process.env.JWT_SECRET;
const ADMIN_OTP_TTL = 10 * 60 * 1000; // 10 minutes
const router        = express.Router();

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────
function generateOtp() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

// Signs a short-lived challenge token that proves the caller completed the
// previous step.  The frontend cannot forge this — it is verified by the
// backend on every subsequent step.
//
// payload must include at least: { adminId, purpose }
// purpose values:
//   "admin-otp-challenge"      — step 1 passed, OTP sent, OTP required
//   "admin-second-pw-challenge"— step 2 passed, second password required
function signChallenge(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: "5m" });
}

// Verifies and decodes a challenge token from the X-Admin-Challenge header.
// Returns the decoded payload or throws if invalid / wrong purpose.
function verifyChallenge(req, expectedPurpose) {
  const token = req.headers["x-admin-challenge"];
  if (!token) throw new Error("Missing authentication challenge");
  const decoded = jwt.verify(token, JWT_SECRET);
  if (decoded.purpose !== expectedPurpose) throw new Error("Invalid challenge token");
  return decoded;
}

// ─────────────────────────────────────────────────────────────────────────────
// STEP 1  POST /api/admin/auth/login
// ─────────────────────────────────────────────────────────────────────────────
// Verifies email + primary password + admin role + account status.
// On success: generates an admin OTP, emails it, returns a short-lived
// challenge token (not the final admin session — that only comes after step 3).
// ─────────────────────────────────────────────────────────────────────────────
router.post("/login", createAuthLimiter("admin-login"), async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ success: false, message: "Email and password are required" });
  }

  try {
    const INVALID = "Invalid credentials";
    const user    = await User.findOne({ email: email.trim().toLowerCase() });

    if (!user)                                 return res.json({ success: false, message: INVALID });
    if (user.role !== "admin")                 return res.json({ success: false, message: INVALID });
    if (user.accountStatus === "deleted")      return res.json({ success: false, message: "Account removed" });
    if (user.accountStatus === "deactivated")  return res.json({ success: false, message: "Account deactivated" });

    const match = await bcrypt.compare(password, user.password);
    if (!match) return res.json({ success: false, message: INVALID });

    // ── Step 1 passed — generate OTP ────────────────────────────────────
    const otp = generateOtp();
    user.adminOtp          = otp;
    user.adminOtpExpiresAt = new Date(Date.now() + ADMIN_OTP_TTL);
    await user.save();

    try {
      await sendAdminOtpEmail(user.email, otp, user.userName);
    } catch (emailErr) {
      console.error("Admin OTP email failed:", emailErr.message);
      // Clear the OTP so it can't be guessed if the email never arrived
      user.adminOtp          = null;
      user.adminOtpExpiresAt = null;
      await user.save();
      return res.status(500).json({
        success: false,
        message: "Could not send authentication code. Please try again.",
      });
    }

    // Issue a short-lived challenge token proving step 1 is complete.
    // The client sends this as X-Admin-Challenge on the OTP step.
    const challengeToken = signChallenge({
      adminId: user._id.toString(),
      purpose: "admin-otp-challenge",
    });

    return res.json({
      success:         true,
      nextStep:        "otp",
      challengeToken,
      message:         "Verification code sent to your email",
    });
  } catch (e) {
    console.error("admin login step 1:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// STEP 2  POST /api/admin/auth/verify-otp
// ─────────────────────────────────────────────────────────────────────────────
// Requires a valid "admin-otp-challenge" token in X-Admin-Challenge.
// Validates the OTP, then returns a new challenge token for step 3.
// Does NOT issue the final session.
// ─────────────────────────────────────────────────────────────────────────────
router.post("/verify-otp", createAuthLimiter("admin-otp"), async (req, res) => {
  const { otp } = req.body;

  if (!otp) {
    return res.status(400).json({ success: false, message: "Verification code is required" });
  }

  try {
    // Verify the step-1 challenge — proves the caller completed step 1
    let challenge;
    try {
      challenge = verifyChallenge(req, "admin-otp-challenge");
    } catch {
      return res.status(401).json({ success: false, message: "Invalid or expired authentication challenge" });
    }

    const user = await User.findById(challenge.adminId);
    if (!user || user.role !== "admin") {
      return res.status(401).json({ success: false, message: "Unauthorised" });
    }
    if (!user.adminOtp || !user.adminOtpExpiresAt) {
      return res.status(400).json({ success: false, message: "No pending verification. Please start again." });
    }
    if (new Date() > user.adminOtpExpiresAt) {
      user.adminOtp = null; user.adminOtpExpiresAt = null; await user.save();
      return res.status(400).json({ success: false, message: "Code expired. Please start again." });
    }
    if (user.adminOtp !== otp.trim()) {
      return res.status(400).json({ success: false, message: "Incorrect code. Please try again." });
    }

    // ── OTP verified — clear it so it can't be replayed ──────────────────
    user.adminOtp          = null;
    user.adminOtpExpiresAt = null;
    await user.save();

    // Check whether a second password has been configured
    if (!user.secondPasswordHash) {
      // Admin hasn't set a second password yet — skip step 3 and issue the
      // final session.  They will be prompted in the dashboard to set one.
      clearRateLimit("admin-login", ipKeyGenerator(req));

      const token = jwt.sign(
        { id: user._id.toString(), role: user.role, email: user.email,
          userName: user.userName, tokenVersion: user.tokenVersion ?? 0 },
        JWT_SECRET,
        { expiresIn: "8h" }
      );
      const isProduction = process.env.NODE_ENV === "production";
      return res.cookie("token", token, {
        httpOnly: true,
        secure:   isProduction,
        sameSite: isProduction ? "none" : "lax",
        maxAge:   8 * 60 * 60 * 1000,
      }).json({
        success:           true,
        nextStep:          "done",
        secondPasswordSet: false,
        token,
        user: { email: user.email, role: user.role, id: user._id.toString(), userName: user.userName },
        message: "Signed in. Please set a second password in Security Settings.",
      });
    }

    // Issue a new challenge token proving step 2 is complete
    const challengeToken = signChallenge({
      adminId: user._id.toString(),
      purpose: "admin-second-pw-challenge",
    });

    return res.json({
      success:         true,
      nextStep:        "second-password",
      challengeToken,
      message:         "OTP verified. Enter your second password.",
    });
  } catch (e) {
    console.error("admin verify-otp step 2:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// STEP 3  POST /api/admin/auth/verify-second-password
// ─────────────────────────────────────────────────────────────────────────────
// Requires a valid "admin-second-pw-challenge" token in X-Admin-Challenge.
// Validates the second password and, on success, issues the final admin
// HttpOnly JWT cookie + response body token (same as the existing flow).
// ─────────────────────────────────────────────────────────────────────────────
router.post("/verify-second-password", createAuthLimiter("admin-second-password"), async (req, res) => {
  const { secondPassword } = req.body;

  if (!secondPassword) {
    return res.status(400).json({ success: false, message: "Second password is required" });
  }

  try {
    // Verify the step-2 challenge — proves the caller completed steps 1 and 2
    let challenge;
    try {
      challenge = verifyChallenge(req, "admin-second-pw-challenge");
    } catch {
      return res.status(401).json({ success: false, message: "Invalid or expired authentication challenge" });
    }

    const user = await User.findById(challenge.adminId);
    if (!user || user.role !== "admin") {
      return res.status(401).json({ success: false, message: "Unauthorised" });
    }
    if (!user.secondPasswordHash) {
      return res.status(400).json({ success: false, message: "Second password not configured" });
    }

    const match = await bcrypt.compare(secondPassword, user.secondPasswordHash);
    if (!match) {
      return res.status(401).json({ success: false, message: "Incorrect second password" });
    }

    // ── All three steps passed — issue the final admin session ────────────
    clearRateLimit("admin-login", ipKeyGenerator(req));

    const token = jwt.sign(
      { id: user._id.toString(), role: user.role, email: user.email,
        userName: user.userName, tokenVersion: user.tokenVersion ?? 0 },
      JWT_SECRET,
      { expiresIn: "8h" }
    );

    const isProduction = process.env.NODE_ENV === "production";
    return res.cookie("token", token, {
      httpOnly: true,
      secure:   isProduction,
      sameSite: isProduction ? "none" : "lax",
      maxAge:   8 * 60 * 60 * 1000,
    }).json({
      success: true,
      nextStep: "done",
      token,
      user: { email: user.email, role: user.role, id: user._id.toString(), userName: user.userName },
      message: "Signed in successfully",
    });
  } catch (e) {
    console.error("admin verify-second-password step 3:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/admin/auth/rate-limit-status?action=<name>
// ─────────────────────────────────────────────────────────────────────────────
// Read-only. Returns remaining rate-limit state for admin auth actions.
// Does NOT consume a request slot.
//
// Valid actions: admin-login | admin-otp | admin-second-password |
//               admin-change-second-password
// ─────────────────────────────────────────────────────────────────────────────
router.get("/rate-limit-status", (req, res) => {
  const VALID = new Set([
    "admin-login", "admin-otp", "admin-second-password", "admin-change-second-password",
  ]);
  const { action } = req.query;
  if (!action || !VALID.has(action)) {
    return res.status(400).json({ success: false, message: "Provide a valid ?action= parameter" });
  }
  const ip     = ipKeyGenerator(req);
  const status = getRateLimitStatus(action, ip);
  return res.json({ success: true, limited: status.limited, remainingSeconds: status.remainingSeconds });
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/admin/auth/second-password
// ─────────────────────────────────────────────────────────────────────────────
// Sets or changes the admin second password from inside the dashboard.
// Requires a fully authenticated admin session (adminMiddleware).
//
// Body when setting for the first time:
//   { newPassword, confirmPassword }
//
// Body when changing an existing second password:
//   { currentPassword, newPassword, confirmPassword }
//
// On success: bumps tokenVersion to invalidate all existing sessions.
// ─────────────────────────────────────────────────────────────────────────────
router.post(
  "/second-password",
  adminMiddleware,
  createAuthLimiter("admin-change-second-password"),
  async (req, res) => {
    const { currentPassword, newPassword, confirmPassword } = req.body;

    if (!newPassword || !confirmPassword) {
      return res.status(400).json({ success: false, message: "New password and confirmation are required" });
    }
    if (newPassword.length < 8) {
      return res.status(400).json({ success: false, message: "Second password must be at least 8 characters" });
    }
    if (newPassword !== confirmPassword) {
      return res.status(400).json({ success: false, message: "Passwords do not match" });
    }

    try {
      const admin = await User.findById(req.user.id);
      if (!admin) return res.status(404).json({ success: false, message: "Admin not found" });

      // If a second password already exists the current one must be provided
      if (admin.secondPasswordHash) {
        if (!currentPassword) {
          return res.status(400).json({ success: false, message: "Current second password is required" });
        }
        const match = await bcrypt.compare(currentPassword, admin.secondPasswordHash);
        if (!match) {
          return res.status(401).json({ success: false, message: "Current second password is incorrect" });
        }
        if (currentPassword === newPassword) {
          return res.status(400).json({ success: false, message: "New password must differ from the current one" });
        }
      }

      admin.secondPasswordHash = await bcrypt.hash(newPassword, 12);
      // Bump tokenVersion → all existing admin sessions (including this one)
      // are invalidated. The admin must re-authenticate on next visit.
      admin.tokenVersion = (admin.tokenVersion ?? 0) + 1;
      await admin.save();

      // Clear the session cookie so the admin is forced to re-login
      const isProduction = process.env.NODE_ENV === "production";
      res.clearCookie("token", {
        httpOnly: true,
        secure:   isProduction,
        sameSite: isProduction ? "none" : "lax",
        path:     "/",
      });

      return res.json({
        success: true,
        message: admin.secondPasswordHash
          ? "Second password updated. Please sign in again."
          : "Second password set. Please sign in again.",
      });
    } catch (e) {
      console.error("admin set-second-password:", e);
      res.status(500).json({ success: false, message: "Server error" });
    }
  }
);

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/admin/auth/second-password/status
// ─────────────────────────────────────────────────────────────────────────────
// Returns whether the authenticated admin has configured a second password.
// Used by the security settings page to show the correct form.
// Never returns the hash.
// ─────────────────────────────────────────────────────────────────────────────
router.get("/second-password/status", adminMiddleware, async (req, res) => {
  try {
    const admin = await User.findById(req.user.id).select("secondPasswordHash").lean();
    if (!admin) return res.status(404).json({ success: false, message: "Admin not found" });
    return res.json({ success: true, isSet: !!admin.secondPasswordHash });
  } catch (e) {
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Existing profile / password management routes (unchanged)
// ─────────────────────────────────────────────────────────────────────────────

router.get("/profile", adminMiddleware, async (req, res) => {
  try {
    const user = await User.findById(req.user.id)
      .select("-password -otp -otpExpiresAt -adminOtp -adminOtpExpiresAt -secondPasswordHash")
      .lean();
    if (!user) return res.status(404).json({ success: false, message: "Admin not found" });
    res.json({
      success: true,
      data: { id: user._id.toString(), userName: user.userName, email: user.email,
              role: user.role, createdAt: user.createdAt },
    });
  } catch (e) {
    res.status(500).json({ success: false, message: "Server error" });
  }
});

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

    const token = jwt.sign(
      { id: admin._id.toString(), role: admin.role, email: admin.email,
        userName: admin.userName, tokenVersion: admin.tokenVersion ?? 0 },
      JWT_SECRET, { expiresIn: "8h" }
    );
    const isProduction = process.env.NODE_ENV === "production";
    res.cookie("token", token, {
      httpOnly: true, secure: isProduction, sameSite: isProduction ? "none" : "lax",
      maxAge: 8 * 60 * 60 * 1000,
    }).json({
      success: true, message: "Profile updated successfully",
      user: { id: admin._id.toString(), email: admin.email, role: admin.role, userName: admin.userName },
    });
  } catch (e) {
    console.error("admin profile update:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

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

    admin.password     = await bcrypt.hash(newPassword, 12);
    admin.tokenVersion = (admin.tokenVersion ?? 0) + 1;
    await admin.save();

    const token = jwt.sign(
      { id: admin._id.toString(), role: admin.role, email: admin.email,
        userName: admin.userName, tokenVersion: admin.tokenVersion },
      JWT_SECRET, { expiresIn: "8h" }
    );
    const isProduction = process.env.NODE_ENV === "production";
    res.cookie("token", token, {
      httpOnly: true, secure: isProduction, sameSite: isProduction ? "none" : "lax",
      maxAge: 8 * 60 * 60 * 1000,
    }).json({ success: true, message: "Password changed successfully" });
  } catch (e) {
    console.error("admin change-password:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

module.exports = router;
