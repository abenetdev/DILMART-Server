const express = require("express");
const { authMiddleware } = require("../../controllers/auth/auth-controller");
const { apiRateLimiter } = require("../../middleware/rateLimiter");
const {
  getAllOrdersOfAllUsers,
  getOrderDetailsForVendor,
  acceptOrder,
  processOrder,
  shipOrder,
  getOrderStats,
} = require("../../controllers/vendor/order-controller");

const router = express.Router();

// All vendor order routes require authentication
router.use(authMiddleware);
router.use(apiRateLimiter);

// ── Read ──────────────────────────────────────────────────────────────────
router.get("/get",         getAllOrdersOfAllUsers);
router.get("/stats",       getOrderStats);
router.get("/details/:id", getOrderDetailsForVendor);

// ── Action-based status transitions (vendor side) ─────────────────────────
// PENDING → CONFIRMED
router.post("/:id/accept",   acceptOrder);
// CONFIRMED → PROCESSING
router.post("/:id/process",  processOrder);
// PROCESSING → SHIPPED  (optional body: { courierName, trackingNumber, shippedDate })
router.post("/:id/ship",     shipOrder);

module.exports = router;
