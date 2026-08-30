const express = require("express");
const { apiRateLimiter } = require("../../middleware/rateLimiter");
const {userMiddleware} = require("../../middleware/auth-middleware");
const {
  getWallet, getTransactions, getWithdrawals,
  requestWithdrawal, getEarningsBreakdown,
  getPayoutSettings, updatePayoutSettings,
} = require("../../controllers/vendor/wallet-controller");

const router = express.Router();

router.use(userMiddleware);

router.get("/",                  apiRateLimiter, getWallet);
router.get("/transactions",      apiRateLimiter, getTransactions);
router.get("/withdrawals",       apiRateLimiter, getWithdrawals);
router.post("/withdraw",         apiRateLimiter, requestWithdrawal);
router.get("/earnings-breakdown", apiRateLimiter, getEarningsBreakdown);
router.get("/payout-settings",   apiRateLimiter, getPayoutSettings);
router.put("/payout-settings",   apiRateLimiter, updatePayoutSettings);

module.exports = router;
