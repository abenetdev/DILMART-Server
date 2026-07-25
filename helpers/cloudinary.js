const cloudinary = require("cloudinary").v2;
const multer = require("multer");
const dotenv = require("dotenv");

dotenv.config();
cloudinary.config({
  cloud_name: process.env.CLAUDINARY_CLOUD_NAME,
  api_key: process.env.CLAUDINARY_API_KEY,
  api_secret: process.env.CLAUDINARY_API_SECRET,
});

const storage = new multer.memoryStorage();

// Single file upload (existing — used by store logo/banner)
async function imageUploadUtil(file) {
  const result = await cloudinary.uploader.upload(file, {
    resource_type: "auto",
  });
  return result;
}

// Multi-file upload: accepts images and video, returns urls array + videoUrl
async function multiMediaUploadUtil(files) {
  const results = await Promise.all(
    files.map((file) => {
      const b64 = Buffer.from(file.buffer).toString("base64");
      const dataUri = "data:" + file.mimetype + ";base64," + b64;
      return cloudinary.uploader.upload(dataUri, {
        resource_type: "auto",
        // Videos get a separate folder
        folder: file.mimetype.startsWith("video/") ? "products/videos" : "products/images",
      });
    })
  );
  return results.map((r) => ({
    url:          r.secure_url,
    publicId:     r.public_id,
    resourceType: r.resource_type, // "image" | "video"
  }));
}

const upload = multer({ storage });

// Multer instance for up to 4 images + 1 video (5 files max)
const uploadMultiple = multer({
  storage,
  limits: { fileSize: 100 * 1024 * 1024 }, // 100 MB max per file
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith("image/") || file.mimetype.startsWith("video/")) {
      cb(null, true);
    } else {
      cb(new Error("Only images and videos are allowed"), false);
    }
  },
}).array("files", 5); // field name "files", max 5

module.exports = { upload, uploadMultiple, imageUploadUtil, multiMediaUploadUtil };
