const express = require("express");
const multer  = require("multer");
const { adminMiddleware } = require("../../controllers/auth/auth-controller");
const {
  adminGetAllCategories,
  adminCreateCategory,
  adminUpdateCategory,
  adminDeleteCategory,
  adminToggleActive,
  adminToggleFeatured,
} = require("../../controllers/category-controller");

const router = express.Router();
router.use(adminMiddleware);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith("image/")) cb(null, true);
    else cb(new Error("Only image files are allowed"), false);
  },
}).single("image");

router.get("/",                    adminGetAllCategories);
router.post("/",          upload,  adminCreateCategory);
router.patch("/:id",      upload,  adminUpdateCategory);
router.delete("/:id",              adminDeleteCategory);
router.patch("/:id/toggle-active",   adminToggleActive);
router.patch("/:id/toggle-featured", adminToggleFeatured);

module.exports = router;
