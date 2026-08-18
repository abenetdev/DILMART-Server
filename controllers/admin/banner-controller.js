const cloudinary = require("cloudinary").v2;
const Banner = require("../../models/Banner");

// ── Helper: upload a buffer to Cloudinary ─────────────────────────────────
async function uploadToCloudinary(buffer, mimetype, folder) {
  const b64 = Buffer.from(buffer).toString("base64");
  const dataUri = `data:${mimetype};base64,${b64}`;
  return cloudinary.uploader.upload(dataUri, {
    folder,
    resource_type: "image",
  });
}

// ── Helper: delete a Cloudinary image by URL ──────────────────────────────
async function deleteFromCloudinary(url) {
  if (!url) return;
  try {
    // Extract public_id from the URL (everything after /upload/ and before extension)
    const match = url.match(/\/upload\/(?:v\d+\/)?(.+)\.\w+$/);
    if (match) {
      await cloudinary.uploader.destroy(match[1]);
    }
  } catch (e) {
    console.error("Cloudinary delete error:", e.message);
  }
}

// ── GET /api/admin/banners  ────────────────────────────────────────────────
// Returns all banners, sorted by order asc
const getAllBanners = async (req, res) => {
  try {
    const banners = await Banner.find({}).sort({ order: 1, createdAt: -1 }).lean();
    res.status(200).json({ success: true, data: banners });
  } catch (e) {
    console.error("getAllBanners:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── POST /api/admin/banners ────────────────────────────────────────────────
// Create a new banner. Expects multipart/form-data.
const createBanner = async (req, res) => {
  try {
    const { title, subtitle, badge, buttonText, buttonLink, order, isActive } =
      req.body;

    // Validate — desktop image is required
    const desktopFile = req.files?.desktopImage?.[0];
    if (!desktopFile) {
      return res
        .status(400)
        .json({ success: false, message: "Desktop image is required" });
    }

    // Upload desktop image
    const desktopResult = await uploadToCloudinary(
      desktopFile.buffer,
      desktopFile.mimetype,
      "banners/desktop"
    );

    // Upload mobile image (optional)
    let mobileImageUrl = "";
    const mobileFile = req.files?.mobileImage?.[0];
    if (mobileFile) {
      const mobileResult = await uploadToCloudinary(
        mobileFile.buffer,
        mobileFile.mimetype,
        "banners/mobile"
      );
      mobileImageUrl = mobileResult.secure_url;
    }

    const banner = await Banner.create({
      title: title || "",
      subtitle: subtitle || "",
      badge: badge || "",
      buttonText: buttonText || "",
      buttonLink: buttonLink || "",
      desktopImage: desktopResult.secure_url,
      mobileImage: mobileImageUrl,
      order: Number(order) || 0,
      isActive: isActive === "false" ? false : true,
    });

    res.status(201).json({ success: true, data: banner });
  } catch (e) {
    console.error("createBanner:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── PATCH /api/admin/banners/:id ──────────────────────────────────────────
// Update banner. Optionally upload new desktop/mobile images.
const updateBanner = async (req, res) => {
  try {
    const { id } = req.params;
    const banner = await Banner.findById(id);
    if (!banner) {
      return res.status(404).json({ success: false, message: "Banner not found" });
    }

    const { title, subtitle, badge, buttonText, buttonLink, order, isActive } =
      req.body;

    // Upload new desktop image if provided
    const desktopFile = req.files?.desktopImage?.[0];
    if (desktopFile) {
      await deleteFromCloudinary(banner.desktopImage);
      const result = await uploadToCloudinary(
        desktopFile.buffer,
        desktopFile.mimetype,
        "banners/desktop"
      );
      banner.desktopImage = result.secure_url;
    }

    // Upload new mobile image if provided
    const mobileFile = req.files?.mobileImage?.[0];
    if (mobileFile) {
      await deleteFromCloudinary(banner.mobileImage);
      const result = await uploadToCloudinary(
        mobileFile.buffer,
        mobileFile.mimetype,
        "banners/mobile"
      );
      banner.mobileImage = result.secure_url;
    }

    // Apply text fields
    if (title !== undefined) banner.title = title;
    if (subtitle !== undefined) banner.subtitle = subtitle;
    if (badge !== undefined) banner.badge = badge;
    if (buttonText !== undefined) banner.buttonText = buttonText;
    if (buttonLink !== undefined) banner.buttonLink = buttonLink;
    if (order !== undefined) banner.order = Number(order);
    if (isActive !== undefined) banner.isActive = isActive !== "false";

    await banner.save();
    res.status(200).json({ success: true, data: banner });
  } catch (e) {
    console.error("updateBanner:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── DELETE /api/admin/banners/:id ─────────────────────────────────────────
const deleteBanner = async (req, res) => {
  try {
    const banner = await Banner.findByIdAndDelete(req.params.id);
    if (!banner) {
      return res.status(404).json({ success: false, message: "Banner not found" });
    }
    // Clean up Cloudinary assets
    await deleteFromCloudinary(banner.desktopImage);
    await deleteFromCloudinary(banner.mobileImage);

    res.status(200).json({ success: true, message: "Banner deleted" });
  } catch (e) {
    console.error("deleteBanner:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── PATCH /api/admin/banners/:id/toggle ───────────────────────────────────
const toggleBanner = async (req, res) => {
  try {
    const banner = await Banner.findById(req.params.id);
    if (!banner) {
      return res.status(404).json({ success: false, message: "Banner not found" });
    }
    banner.isActive = !banner.isActive;
    await banner.save();
    res.status(200).json({ success: true, data: banner });
  } catch (e) {
    console.error("toggleBanner:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── PATCH /api/admin/banners/reorder ──────────────────────────────────────
// Body: { orders: [{ id, order }, ...] }
const reorderBanners = async (req, res) => {
  try {
    const { orders } = req.body;
    if (!Array.isArray(orders)) {
      return res.status(400).json({ success: false, message: "orders must be an array" });
    }
    await Promise.all(
      orders.map(({ id, order }) =>
        Banner.findByIdAndUpdate(id, { order: Number(order) })
      )
    );
    res.status(200).json({ success: true, message: "Order updated" });
  } catch (e) {
    console.error("reorderBanners:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── GET /api/shop/home (public) – active banners for the homepage ──────────
const getActiveBanners = async (req, res) => {
  try {
    const banners = await Banner.find({ isActive: true })
      .sort({ order: 1, createdAt: -1 })
      .lean();
    res.status(200).json({ success: true, data: banners });
  } catch (e) {
    console.error("getActiveBanners:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

module.exports = {
  getAllBanners,
  createBanner,
  updateBanner,
  deleteBanner,
  toggleBanner,
  reorderBanners,
  getActiveBanners,
};
