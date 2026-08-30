const express = require("express");
const { apiRateLimiter } = require("../../middleware/rateLimiter");
const { adminMiddleware } = require("../../middleware/auth-middleware");
const { getDashboard } = require("../../controllers/admin/dashboard-controller");

const router = express.Router();

router.use(adminMiddleware);
router.get("/", apiRateLimiter, getDashboard);

module.exports = router;
