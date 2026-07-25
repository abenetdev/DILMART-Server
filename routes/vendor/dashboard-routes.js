const express = require("express");
const { authMiddleware } = require("../../controllers/auth/auth-controller");
const { apiRateLimiter } = require("../../middleware/rateLimiter");
const { getDashboard } = require("../../controllers/vendor/dashboard-controller");
const router = express.Router();

router.use(authMiddleware);
router.get("/", apiRateLimiter, getDashboard);

module.exports = router;
