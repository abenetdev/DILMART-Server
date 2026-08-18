const express = require("express");
const { adminMiddleware } = require("../../controllers/auth/auth-controller");
const { apiRateLimiter } = require("../../middleware/rateLimiter");
const {
  getCommissionSettings,
  updateCommissionSettings,
} = require("../../controllers/admin/settings-controller");

const router = express.Router();

// All settings routes require admin authentication
router.use(adminMiddleware);

router.get("/commission",  apiRateLimiter, getCommissionSettings);
router.put("/commission",  apiRateLimiter, updateCommissionSettings);

module.exports = router;
