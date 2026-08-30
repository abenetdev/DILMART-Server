const express = require("express");
const { apiRateLimiter } = require("../../middleware/rateLimiter");
const { getDashboard } = require("../../controllers/vendor/dashboard-controller");
const {userMiddleware} = require("../../middleware/auth-middleware");
const router = express.Router();

router.use(userMiddleware);
router.get("/", apiRateLimiter, getDashboard);

module.exports = router;
