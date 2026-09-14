const jwt    = require("jsonwebtoken");
const User   = require("../models/User");

const JWT_SECRET = process.env.JWT_SECRET;

const userMiddleware = async (req, res, next) => {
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

    // DB lookup — validates accountStatus, tokenVersion, and confirms role is
    // still "admin" in the database (not just in the JWT payload).
    // This closes the gap where a deactivated admin or a session invalidated
    // by a password/second-password change would otherwise still be accepted
    // until the 8-hour JWT expiry.
    const user = await User.findById(userId)
      .select("accountStatus tokenVersion role")
      .lean();

    if (!user) {
      return res.status(401).json({ success: false, message: "Unauthorised user!" });
    }
    if (user.role !== "admin") {
      return res.status(403).json({ success: false, message: "Admin access required" });
    }
    if (user.accountStatus === "deactivated" || user.accountStatus === "deleted") {
      return res.status(401).json({ success: false, message: "Your account has been suspended." });
    }
    if ((decoded.tokenVersion ?? 0) !== (user.tokenVersion ?? 0)) {
      return res.status(401).json({ success: false, message: "Session expired. Please log in again." });
    }

    req.user = { ...decoded, id: userId ? userId.toString() : undefined, role: "admin" };
    next();
  } catch {
    res.status(401).json({ success: false, message: "Unauthorised user!" });
  }
};

module.exports = { userMiddleware, adminMiddleware };