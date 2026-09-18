const express = require("express");
const { apiRateLimiter } = require("../../middleware/rateLimiter");

const {
  getFilteredProducts,
  getProductDetails,
  getProductDetailsBySlug,
  getSuperDeals,
} = require("../../controllers/shop/products-controller");

const router = express.Router();

router.get("/get",              apiRateLimiter, getFilteredProducts);
router.get("/super-deals",      apiRateLimiter, getSuperDeals);
// Slug route MUST be declared before /:id so Express doesn't swallow "slug" as an id
router.get("/slug/:slug",       apiRateLimiter, getProductDetailsBySlug);
router.get("/get/:id",          apiRateLimiter, getProductDetails);

module.exports = router;
