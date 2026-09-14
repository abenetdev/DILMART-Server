/**
 * google-auth-controller.js
 * Handles POST /api/auth/google
 *
 * Flow:
 *  1. Verify the Google ID token server-side using google-auth-library
 *  2. Find or create a user — NEVER create vendors/admins via Google
 *  3. Issue our own JWT (same format as email/password login)
 */

const jwt  = require("jsonwebtoken");
const User = require("../../models/User");
const { verifyGoogleToken } = require("../../helpers/googleAuth");
const { clearRateLimit }    = require("../../middleware/rateLimiter");
const { ipKeyGenerator }    = require("express-rate-limit");

const JWT_SECRET   = process.env.JWT_SECRET;
const IS_PROD      = process.env.NODE_ENV === "production";

/**
 * Derive a safe, unique username from a Google name + email.
 * Tries "firstname", then "firstname_lastname", then appends random digits.
 */
async function deriveUniqueUsername(name, email) {
  // Start from the Google display name — strip non-alphanumeric chars
  const base = (name || email.split("@")[0])
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 20) || "user";

  // Check if base is free
  if (!(await User.findOne({ userName: base }))) return base;

  // Append random 4-digit suffix and retry up to 10 times
  for (let i = 0; i < 10; i++) {
    const candidate = `${base}${Math.floor(1000 + Math.random() * 9000)}`;
    if (!(await User.findOne({ userName: candidate }))) return candidate;
  }

  // Last resort: timestamp suffix
  return `${base}${Date.now()}`;
}

/**
 * POST /api/auth/google
 * Body: { idToken: string }
 */
const googleAuth = async (req, res) => {
  try {
    const { idToken } = req.body;

    if (!idToken || typeof idToken !== "string" || idToken.trim() === "") {
      return res.status(400).json({ success: false, message: "ID token is required" });
    }

    // ── 1. Verify token with Google ────────────────────────────────────────
    let googlePayload;
    try {
      googlePayload = await verifyGoogleToken(idToken);
    } catch (verifyErr) {
      console.warn("Google token verification failed:", verifyErr.message);
      return res.status(401).json({
        success: false,
        message: "Invalid or expired Google token. Please try again.",
      });
    }

    const { googleId, name, email, picture } = googlePayload;

    // ── 2. Find existing user ──────────────────────────────────────────────
    let user = await User.findOne({
      $or: [{ googleId }, { email }],
    });

    if (user) {
      // ── Case A: account is deleted / deactivated ───────────────────────
      if (user.accountStatus === "deleted") {
        return res.status(403).json({ success: false, message: "This account has been removed." });
      }
      if (user.accountStatus === "deactivated") {
        return res.status(403).json({ success: false, message: "Your account has been deactivated. Please contact support." });
      }

      // ── Case B: email-only account → link Google ───────────────────────
      if (!user.googleId) {
        user.googleId     = googleId;
        user.avatar       = user.avatar || picture;
        user.authProvider = "google";   // mark as linked; they can still use password
        user.isEmailVerified = true;    // Google email is verified
        await user.save();
      }
      // ── Case C: already linked → just log in (no changes needed) ──────

    } else {
      // ── Case D: brand-new user — create account ────────────────────────
      const userName = await deriveUniqueUsername(name, email);

      user = new User({
        userName,
        email,
        password:        null,          // no password for Google-only accounts
        role:            "user",        // ALWAYS "user" — never vendor/admin
        googleId,
        avatar:          picture,
        authProvider:    "google",
        isEmailVerified: true,          // Google has already verified the email
        accountStatus:   "active",
      });
      await user.save();
    }

    // ── 3. Issue JWT (identical format to email/password login) ───────────
    const userId = user._id.toString();
    const token  = jwt.sign(
      {
        id:           userId,
        role:         user.role,
        email:        user.email,
        userName:     user.userName,
        tokenVersion: user.tokenVersion ?? 0,
      },
      JWT_SECRET,
      { expiresIn: "7d" }
    );

    // Successful Google authentication — clear any previous login rate-limit
    // record for this IP so the user is not shown a countdown after logout.
    // Only the "login" action is cleared; all other endpoints are unaffected.
    clearRateLimit("login", ipKeyGenerator(req));

    res.cookie("token", token, {
      httpOnly: true,
      secure:   IS_PROD,
      sameSite: IS_PROD ? "none" : "lax",
      maxAge:   7 * 24 * 60 * 60 * 1000,
    }).json({
      success: true,
      message: "Signed in with Google",
      token,  // also in body for localStorage (incognito / cross-site)
      user: {
        id:       userId,
        email:    user.email,
        role:     user.role,
        userName: user.userName,
        avatar:   user.avatar,
      },
    });

  } catch (e) {
    console.error("googleAuth controller:", e);
    res.status(500).json({ success: false, message: "Server error during Google sign-in" });
  }
};

module.exports = { googleAuth };
