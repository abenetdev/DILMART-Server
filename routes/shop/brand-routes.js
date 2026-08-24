const express = require("express");
const { apiRateLimiter } = require("../../middleware/rateLimiter");
const { getActiveBrands } = require("../../controllers/brand-controller");

const router = express.Router();

router.get("/", apiRateLimiter, getActiveBrands);

module.exports = router;
