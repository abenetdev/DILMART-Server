/**
 * Vendor FCM Routes
 *
 * POST   /api/vendor/fcm-token          — register a device token
 * DELETE /api/vendor/fcm-token          — deregister a device token
 * GET    /api/vendor/fcm-token/status   — check if vendor has active token(s)
 *
 * All routes require authentication via authMiddleware.
 * Role enforcement (vendor-only) is handled inside the controller.
 */

const express = require("express");
const { authMiddleware } = require("../../controllers/auth/auth-controller");
const { apiRateLimiter }  = require("../../middleware/rateLimiter");
const {
  registerToken,
  deregisterToken,
  getTokenStatus,
} = require("../../controllers/vendor/fcm-controller");

const router = express.Router();

// All routes require a valid JWT
router.use(authMiddleware);
router.use(apiRateLimiter);

router.post(  "/",       registerToken);
router.delete("/",       deregisterToken);
router.get(   "/status", getTokenStatus);

module.exports = router;
