const express = require("express");
const multer  = require("multer");
const {userMiddleware} = require("../../middleware/auth-middleware");
const {
  applyToBecomeSeller,
  getSellerStatus,
} = require("../../controllers/shop/seller-controller");

const router = express.Router();
router.use(userMiddleware);

// Accept a single "licenceDocument" file (images + PDFs)
const licenceUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
  fileFilter: (req, file, cb) => {
    const allowed = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
    if (allowed.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error("Only images (JPEG, PNG, WebP) and PDF files are allowed"), false);
    }
  },
}).single("licenceDocument");

router.post("/apply", licenceUpload, applyToBecomeSeller);
router.get("/status", getSellerStatus);

module.exports = router;
