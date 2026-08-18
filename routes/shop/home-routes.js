const express = require("express");
const { apiRateLimiter } = require("../../middleware/rateLimiter");
const { getHomeData } = require("../../controllers/shop/home-controller");
const { getActiveBanners } = require("../../controllers/admin/banner-controller");
const router = express.Router();

router.get("/", apiRateLimiter, getHomeData);
router.get("/banners", apiRateLimiter, getActiveBanners);

module.exports = router;
