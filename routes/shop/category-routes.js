const express = require("express");
const { apiRateLimiter } = require("../../middleware/rateLimiter");
const {
  getActiveCategories,
  getFeaturedCategories,
  getCategoryBySlug,
} = require("../../controllers/category-controller");

const router = express.Router();

router.get("/",          apiRateLimiter, getActiveCategories);
router.get("/featured",  apiRateLimiter, getFeaturedCategories);
router.get("/:slug",     apiRateLimiter, getCategoryBySlug);

module.exports = router;
