const express = require("express");
const { apiRateLimiter } = require("../../middleware/rateLimiter");
const {userMiddleware} = require("../../middleware/auth-middleware");
const { getProfile, updateProfile, changePassword } = require("../../controllers/vendor/profile-controller");

const router = express.Router();

router.use(userMiddleware);

router.get("/",                 apiRateLimiter, getProfile);
router.put("/",                 apiRateLimiter, updateProfile);
router.put("/change-password",  apiRateLimiter, changePassword);

module.exports = router;
