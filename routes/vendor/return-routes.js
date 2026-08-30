const express = require("express");
const { apiRateLimiter } = require("../../middleware/rateLimiter");
const {userMiddleware} = require("../../middleware/auth-middleware");
const {
  listVendorReturns, getVendorReturnDetail,
  approveReturn, rejectReturn,
  confirmReturnReceived, submitInspectionResult,
} = require("../../controllers/vendor/return-controller");

const router = express.Router();
router.use(userMiddleware);
router.use(apiRateLimiter);

router.get("/",                          listVendorReturns);
router.get("/:id",                       getVendorReturnDetail);
router.post("/:id/approve",              approveReturn);
router.post("/:id/reject",               rejectReturn);
router.post("/:id/confirm-received",     confirmReturnReceived);
router.post("/:id/submit-inspection",    submitInspectionResult);

module.exports = router;
