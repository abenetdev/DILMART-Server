const express = require("express");
const { adminMiddleware } = require("../../middleware/auth-middleware");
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
