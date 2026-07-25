const express = require("express");
const { adminMiddleware } = require("../../controllers/auth/auth-controller");
const { apiRateLimiter } = require("../../middleware/rateLimiter");
const {
  getAllProducts,
  getProductStats,
  getProductById,
  editProduct,
  unpublishProduct,
  publishProduct,
  softDeleteProduct,
  restoreProduct,
  bulkAction,
  getProductOrders,
} = require("../../controllers/admin/products-controller");

const router = express.Router();

// All routes require admin JWT
router.use(adminMiddleware);

// ── Stats ──────────────────────────────────────────────────────────────────
router.get("/stats",                    apiRateLimiter, getProductStats);

// ── List / Search / Filter ─────────────────────────────────────────────────
router.get("/",                         apiRateLimiter, getAllProducts);

// ── Bulk Operations (must be before /:id routes) ──────────────────────────
router.patch("/bulk",                   apiRateLimiter, bulkAction);

// ── Single Product ────────────────────────────────────────────────────────
router.get("/:id",                      apiRateLimiter, getProductById);
router.patch("/:id",                    apiRateLimiter, editProduct);
router.patch("/:id/unpublish",          apiRateLimiter, unpublishProduct);
router.patch("/:id/publish",            apiRateLimiter, publishProduct);
router.delete("/:id",                   apiRateLimiter, softDeleteProduct);
router.patch("/:id/restore",            apiRateLimiter, restoreProduct);

// ── Related Data ──────────────────────────────────────────────────────────
router.get("/:id/orders",               apiRateLimiter, getProductOrders);

module.exports = router;
