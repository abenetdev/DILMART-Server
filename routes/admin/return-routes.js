const express = require("express");
const { adminMiddleware } = require("../../controllers/auth/auth-controller");
const { apiRateLimiter } = require("../../middleware/rateLimiter");
const {
  listAllReturns, getReturnDetail,
  adminApproveReturn, adminRejectReturn,
  adminApproveRefund, adminProcessRefund,
  adminApproveReplacement,
} = require("../../controllers/admin/return-controller");

const router = express.Router();
router.use(adminMiddleware);
router.use(apiRateLimiter);

router.get("/",                          listAllReturns);
router.get("/:id",                       getReturnDetail);
router.post("/:id/approve",              adminApproveReturn);
router.post("/:id/reject",               adminRejectReturn);
router.post("/:id/approve-refund",       adminApproveRefund);
router.post("/:id/process-refund",       adminProcessRefund);
router.post("/:id/approve-replacement",  adminApproveReplacement);

module.exports = router;
