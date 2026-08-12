const express = require("express");
const multer  = require("multer");
const { authMiddleware } = require("../../controllers/auth/auth-controller");
const { apiRateLimiter } = require("../../middleware/rateLimiter");
const {
  createReturnRequest, listMyReturnRequests, getMyReturnRequest,
  checkOrderEligibility, cancelReturnRequest, escalateReturnRequest,
  submitReturnShipment,
} = require("../../controllers/shop/return-controller");

const router = express.Router();
router.use(authMiddleware);
router.use(apiRateLimiter);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

router.post("/",                           upload.array("files", 5), createReturnRequest);
router.get("/",                            listMyReturnRequests);
router.get("/eligibility/:orderId",        checkOrderEligibility);
router.get("/:id",                         getMyReturnRequest);
router.post("/:id/cancel",                 cancelReturnRequest);
router.post("/:id/escalate",              escalateReturnRequest);
router.post("/:id/ship-return",           submitReturnShipment);

module.exports = router;
