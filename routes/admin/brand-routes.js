const express = require("express");
const multer  = require("multer");
const { adminMiddleware } = require("../../controllers/auth/auth-controller");
const {
  adminGetAllBrands,
  adminCreateBrand,
  adminUpdateBrand,
  adminDeleteBrand,
  adminToggleBrandActive,
} = require("../../controllers/brand-controller");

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

router.get("/",                       adminGetAllBrands);
router.post("/",           upload,    adminCreateBrand);
router.patch("/:id",       upload,    adminUpdateBrand);
router.delete("/:id",                 adminDeleteBrand);
router.patch("/:id/toggle-active",    adminToggleBrandActive);

module.exports = router;
