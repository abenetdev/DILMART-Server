const express = require("express");
const multer = require("multer");
const { adminMiddleware } = require("../../controllers/auth/auth-controller");
const {
  getAllBanners,
  createBanner,
  updateBanner,
  deleteBanner,
  toggleBanner,
  reorderBanners,
} = require("../../controllers/admin/banner-controller");

const router = express.Router();

// All admin banner routes require admin JWT
router.use(adminMiddleware);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB per image
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith("image/")) cb(null, true);
    else cb(new Error("Only image files are allowed"), false);
  },
}).fields([
  { name: "desktopImage", maxCount: 1 },
  { name: "mobileImage",  maxCount: 1 },
]);

router.get("/",                getAllBanners);
router.post("/",     upload,   createBanner);
router.patch("/reorder",       reorderBanners);   // must be before /:id
router.patch("/:id", upload,   updateBanner);
router.delete("/:id",          deleteBanner);
router.patch("/:id/toggle",    toggleBanner);

module.exports = router;
