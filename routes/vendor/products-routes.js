const express = require("express");
const { authMiddleware } = require("../../controllers/auth/auth-controller");
const { apiRateLimiter } = require("../../middleware/rateLimiter");
const { upload, uploadMultiple } = require("../../helpers/cloudinary");
const {
  handleImageUpload,
  handleMultiMediaUpload,
  addProduct,
  editProduct,
  fetchAllProducts,
  deleteProduct,
  getProductById,
  bulkUpdateStatus,
  setSuperDeal,
  cancelSuperDeal,
} = require("../../controllers/vendor/products-controller");

const router = express.Router();

router.use(authMiddleware);

// Single image (store logo/banner)
router.post("/upload-image",  apiRateLimiter, upload.single("my_file"),   handleImageUpload);

// Multi-media: up to 4 images + 1 video, field name "files"
router.post("/upload-media",  apiRateLimiter, (req, res, next) => {
  uploadMultiple(req, res, (err) => {
    if (err) return res.status(400).json({ success: false, message: err.message });
    next();
  });
}, handleMultiMediaUpload);

router.post("/add",          apiRateLimiter, addProduct);
router.get("/get",           apiRateLimiter, fetchAllProducts);
router.get("/get/:id",       apiRateLimiter, getProductById);
router.put("/edit/:id",      apiRateLimiter, editProduct);
router.delete("/delete/:id", apiRateLimiter, deleteProduct);
router.put("/bulk-status",   apiRateLimiter, bulkUpdateStatus);

// Super deals
router.put("/super-deal/:id",        apiRateLimiter, setSuperDeal);
router.delete("/super-deal/:id",     apiRateLimiter, cancelSuperDeal);

module.exports = router;
