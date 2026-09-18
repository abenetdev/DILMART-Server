const express = require("express");
const http    = require("http");
const { Server } = require("socket.io");
const mongoose = require("mongoose");
const cookieParser = require("cookie-parser");
const cors = require("cors");

// ── Load environment variables FIRST, before any other imports ────────────
require("dotenv").config();

const authRouter = require("./routes/auth/auth-routes");
const adminProductsRouter = require("./routes/admin/products-routes");
const adminOrderRouter = require("./routes/admin/order-routes");
const adminDashboardRouter = require("./routes/admin/dashboard-routes");
const adminVendorsRouter = require("./routes/admin/vendors-routes");
const adminWithdrawalsRouter = require("./routes/admin/withdrawals-routes");

// Vendor routes
const vendorProductsRouter = require("./routes/vendor/products-routes");
const vendorOrderRouter    = require("./routes/vendor/order-routes");
const vendorStoreRouter    = require("./routes/vendor/store-routes");
const vendorWalletRouter   = require("./routes/vendor/wallet-routes");
const vendorDashboardRouter = require("./routes/vendor/dashboard-routes");
const vendorNotificationRouter = require("./routes/vendor/notification-routes");
const vendorReturnRouter   = require("./routes/vendor/return-routes");

const shopProductsRouter    = require("./routes/shop/products-routes");
const shopCartRouter        = require("./routes/shop/cart-routes");
const shopAddressRouter     = require("./routes/shop/address-routes");
const shopOrderRouter       = require("./routes/shop/order-routes");
const shopSearchRouter      = require("./routes/shop/search-routes");
const shopReviewRouter      = require("./routes/shop/review-routes");
const shopWishlistRouter    = require("./routes/shop/wishlist-routes");
const shopHomeRouter        = require("./routes/shop/home-routes");
const shopStoreRouter       = require("./routes/shop/store-routes");
const shopSellerRouter      = require("./routes/shop/seller-routes");
const shopReturnRouter      = require("./routes/shop/return-routes");

const adminAuthRouter             = require("./routes/admin/auth-routes");
const adminSellerAppRouter        = require("./routes/admin/seller-application-routes");
const adminCustomersRouter        = require("./routes/admin/customers-routes");
const adminReturnRouter           = require("./routes/admin/return-routes");
const adminCategoryRouter         = require("./routes/admin/category-routes");
const adminBannerRouter           = require("./routes/admin/banner-routes");
const adminSettingsRouter         = require("./routes/admin/settings-routes");
const adminBrandRouter            = require("./routes/admin/brand-routes");
const vendorProfileRouter         = require("./routes/vendor/profile-routes");
const commonFeatureRouter         = require("./routes/common/feature-routes");
const shopCategoryRouter          = require("./routes/shop/category-routes");
const shopBrandRouter             = require("./routes/shop/brand-routes");
const { connectDB } = require("./config/db");

const { initNotificationService } = require("./services/notificationService");
const app = express();
const PORT = process.env.PORT || 5000;

// Trust the first proxy (required on Render/Heroku/etc. so express-rate-limit
// and other middleware can read the real client IP from X-Forwarded-For)
app.set("trust proxy", 1);

// Allowed origins: production Vercel URL + local dev
const allowedOrigins = [
  process.env.CLIENT_BASE_URL,       // e.g. https://your-app.vercel.app
  "http://localhost:5173",           // local dev fallback
].filter(Boolean);

// ── HTTP server + Socket.IO ────────────────────────────────────────────────
const httpServer = http.createServer(app);

const io = new Server(httpServer, {
  cors: {
    origin:      allowedOrigins,
    methods:     ["GET", "POST"],
    credentials: true,
  },
});

// Inject io into the notification service so it can emit events
initNotificationService(io);

// ── Socket.IO: vendor private rooms ────────────────────────────────────────
io.on("connection", (socket) => {
  // Vendor joins their private room after login
  socket.on("joinVendorRoom", (vendorId) => {
    if (vendorId && typeof vendorId === "string") {
      const room = `vendor_${vendorId}`;
      socket.join(room);
      console.log(`Socket ${socket.id} joined room ${room}`);
    }
  });

  socket.on("leaveVendorRoom", (vendorId) => {
    if (vendorId && typeof vendorId === "string") {
      const room = `vendor_${vendorId}`;
      socket.leave(room);
    }
  });

  socket.on("disconnect", () => {
    // Socket.IO cleans up rooms automatically on disconnect
  });
});

connectDB();

app.use(
  cors({
    origin: allowedOrigins,
    methods: ["GET", "POST", "DELETE", "PUT", "PATCH"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "Cache-Control",
      "Expires",
      "Pragma",
      "X-Admin-Challenge",   // required for admin multi-step auth challenge tokens
    ],
    credentials: true,
  })
);

app.use(cookieParser());
app.use(express.json());

app.use("/api/auth", authRouter);

app.use("/api/admin/auth",                adminAuthRouter);
app.use("/api/admin/dashboard",           adminDashboardRouter);
app.use("/api/admin/vendors",             adminVendorsRouter);
app.use("/api/admin/withdrawals",         adminWithdrawalsRouter);
app.use("/api/admin/products",            adminProductsRouter);
app.use("/api/admin/orders",              adminOrderRouter);
app.use("/api/admin/seller-applications", adminSellerAppRouter);
app.use("/api/admin/customers",           adminCustomersRouter);
app.use("/api/admin/returns",             adminReturnRouter);
app.use("/api/admin/categories",          adminCategoryRouter);
app.use("/api/admin/banners",             adminBannerRouter);
app.use("/api/admin/settings",            adminSettingsRouter);
app.use("/api/admin/brands",              adminBrandRouter);

app.use("/api/vendor/products",      vendorProductsRouter);
app.use("/api/vendor/orders",        vendorOrderRouter);
app.use("/api/vendor/store",         vendorStoreRouter);
app.use("/api/vendor/wallet",        vendorWalletRouter);
app.use("/api/vendor/dashboard",     vendorDashboardRouter);
app.use("/api/vendor/notifications", vendorNotificationRouter);
app.use("/api/vendor/profile",       vendorProfileRouter);
app.use("/api/vendor/returns",       vendorReturnRouter);

app.use("/api/shop/products", shopProductsRouter);
app.use("/api/shop/cart",     shopCartRouter);
app.use("/api/shop/address",  shopAddressRouter);
app.use("/api/shop/order",    shopOrderRouter);
app.use("/api/shop/search",   shopSearchRouter);
app.use("/api/shop/review",   shopReviewRouter);
app.use("/api/shop/wishlist", shopWishlistRouter);
app.use("/api/shop/home",     shopHomeRouter);
app.use("/api/shop/store",    shopStoreRouter);
app.use("/api/shop/seller",   shopSellerRouter);
app.use("/api/shop/returns",  shopReturnRouter);
app.use("/api/shop/categories", shopCategoryRouter);
app.use("/api/shop/brands",     shopBrandRouter);

app.use("/api/common/feature", commonFeatureRouter);

// ── Bot / crawler OG meta injection ───────────────────────────────────────
// Social crawlers (WhatsApp, Telegram, Facebook, Twitter/X, LinkedIn, etc.)
// don't execute JavaScript — they only read the raw HTML.
//
// /p/:slug  — primary public product URL (slug-based, clean)
// /product/:id — legacy URL, kept for backward compat
//
// For bots: fetch product from DB → return minimal HTML with OG tags
// For real browsers: redirect to the correct frontend SPA URL

const Product = require("./models/Product");

const BOT_UA = /bot|crawler|spider|crawling|facebookexternalhit|whatsapp|telegrambot|twitterbot|linkedinbot|slackbot|discordbot|applebot|bingbot|googlebot/i;

const CLIENT_ORIGIN = process.env.CLIENT_BASE_URL || "https://dilmart.et";

/** Build and send the OG HTML response for a product. */
function sendProductOgHtml(res, product, canonicalUrl) {
  const title       = product.name || product.title || "DilMart Product";
  const description = product.description
    ? product.description.replace(/\n/g, " ").slice(0, 200)
    : `Buy ${title} on DilMart — Ethiopia's marketplace.`;
  const rawImage    = (product.images && product.images[0]) || product.image
    || `${CLIENT_ORIGIN}/icons/icon-512x512.png`;
  const image       = rawImage.replace(/^http:\/\//, "https://");
  const price       = product.salePrice > 0 ? product.salePrice : product.price;
  const priceStr    = price ? `ETB ${price.toLocaleString()} — ` : "";

  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${title} | DilMart</title>
  <meta name="description" content="${priceStr}${description}" />

  <!-- Open Graph -->
  <meta property="og:type"         content="product" />
  <meta property="og:url"          content="${canonicalUrl}" />
  <meta property="og:title"        content="${title} | DilMart" />
  <meta property="og:description"  content="${priceStr}${description}" />
  <meta property="og:image"        content="${image}" />
  <meta property="og:image:width"  content="800" />
  <meta property="og:image:height" content="800" />
  <meta property="og:site_name"    content="DilMart" />
  <meta property="og:locale"       content="en_ET" />

  <!-- Twitter / X card -->
  <meta name="twitter:card"        content="summary_large_image" />
  <meta name="twitter:title"       content="${title} | DilMart" />
  <meta name="twitter:description" content="${priceStr}${description}" />
  <meta name="twitter:image"       content="${image}" />

  <link rel="canonical" href="${canonicalUrl}" />
</head>
<body>
  <a href="${canonicalUrl}">View ${title} on DilMart</a>
</body>
</html>`);
}

// ── /p/:slug — primary clean product URL ──────────────────────────────────
app.get("/p/:slug", async (req, res, next) => {
  const { slug } = req.params;
  const ua       = req.headers["user-agent"] || "";
  const isBot    = BOT_UA.test(ua);

  // Validate slug format
  if (!slug || !/^[a-z0-9-]+$/.test(slug)) {
    return res.redirect(302, CLIENT_ORIGIN);
  }

  if (!isBot) {
    // Real browser — redirect to the Vercel SPA; React Router renders the page
    return res.redirect(302, `${CLIENT_ORIGIN}/p/${slug}`);
  }

  // Bot — serve OG HTML
  try {
    const product = await Product.findOne({
      slug,
      status:      "active",
      isDeleted:   { $ne: true },
    }).lean();

    if (!product) return res.redirect(302, CLIENT_ORIGIN);

    const canonicalUrl = `${CLIENT_ORIGIN}/p/${slug}`;
    sendProductOgHtml(res, product, canonicalUrl);
  } catch (err) {
    next(err);
  }
});

// ── /product/:id — legacy URL, kept for backward compat ───────────────────
// Real browsers are redirected to /p/:slug (clean URL).
// Bots still get OG HTML so old shared links keep their previews.
app.get("/product/:id", async (req, res, next) => {
  const ua    = req.headers["user-agent"] || "";
  const isBot = BOT_UA.test(ua);

  try {
    const product = await Product.findById(req.params.id).lean();

    if (!product || product.status !== "active" || product.isDeleted) {
      return res.redirect(302, CLIENT_ORIGIN);
    }

    // Prefer the clean slug URL; fall back to the id-based URL if no slug yet
    const targetPath = product.slug
      ? `/p/${product.slug}`
      : `/product/${product._id}`;

    if (!isBot) {
      // Real browser — send to the clean frontend URL
      return res.redirect(301, `${CLIENT_ORIGIN}${targetPath}`);
    }

    // Bot — serve OG HTML with canonical pointing at the clean URL
    const canonicalUrl = `${CLIENT_ORIGIN}${targetPath}`;
    sendProductOgHtml(res, product, canonicalUrl);
  } catch (err) {
    next(err);
  }
});

// ── Store OG support ───────────────────────────────────────────────────────

const Store = require("./models/Store");

/**
 * Deterministic hue from a string — same slug always produces the same color.
 * Returns an hsl() CSS color string with good saturation/lightness for avatars.
 */
function slugToHslColor(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = str.charCodeAt(i) + ((hash << 5) - hash);
    hash |= 0; // convert to 32-bit int
  }
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue}, 55%, 40%)`;
}

/**
 * GET /store-avatar/:slug
 * Returns a deterministic SVG letter-avatar for stores without a logo.
 * The background colour is derived from the slug so it's always the same.
 * Cached aggressively — immutable for a given slug+letter combination.
 */
app.get("/store-avatar/:slug", async (req, res) => {
  const { slug } = req.params;

  // Validate slug
  if (!slug || !/^[a-z0-9-]+$/.test(slug)) {
    return res.status(400).send("Invalid slug");
  }

  try {
    // Try to get the real store name for a better first letter
    const store = await Store.findOne({ slug }).select("storeName").lean();
    const letter = (store?.storeName?.[0] || slug[0]).toUpperCase();
    const bg     = slugToHslColor(slug);

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="200" height="200">
  <rect width="200" height="200" rx="0" fill="${bg}"/>
  <text
    x="100" y="100"
    dominant-baseline="central"
    text-anchor="middle"
    font-family="system-ui, -apple-system, Arial, sans-serif"
    font-size="100"
    font-weight="700"
    fill="white"
  >${letter}</text>
</svg>`;

    res
      .setHeader("Content-Type", "image/svg+xml")
      .setHeader("Cache-Control", "public, max-age=86400, immutable")
      .send(svg);
  } catch (err) {
    // Fallback: plain grey avatar with "S"
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="200" height="200">
  <rect width="200" height="200" fill="#6b7280"/>
  <text x="100" y="100" dominant-baseline="central" text-anchor="middle"
    font-family="Arial, sans-serif" font-size="100" font-weight="700" fill="white">S</text>
</svg>`;
    res.setHeader("Content-Type", "image/svg+xml").send(svg);
  }
});

// ── /store/:slug — store OG handler ───────────────────────────────────────
// Bots get OG HTML with the store's name, image, and description.
// Real browsers are redirected to the Vercel frontend (SPA handles the route).
app.get("/store/:slug", async (req, res, next) => {
  const { slug } = req.params;
  const ua       = req.headers["user-agent"] || "";
  const isBot    = BOT_UA.test(ua);

  // Basic slug validation
  if (!slug || !/^[a-z0-9-]+$/.test(slug)) {
    return res.redirect(302, CLIENT_ORIGIN);
  }

  if (!isBot) {
    // Real browser — SPA handles /store/:slug via React Router
    return res.redirect(302, `${CLIENT_ORIGIN}/store/${slug}`);
  }

  // Bot — build and return OG HTML
  try {
    const store = await Store.findOne({ slug, status: "active" })
      .select("storeName slug logo description businessCategory city primaryColor")
      .lean();

    if (!store) return res.redirect(302, `${CLIENT_ORIGIN}/stores`);

    const canonicalUrl  = `${CLIENT_ORIGIN}/store/${slug}`;

    const title       = store.storeName || "DilMart Store";
    const description = store.description
      ? store.description.replace(/\n/g, " ").slice(0, 200)
      : `Shop products from ${title} on DilMart.`;

    // Use store logo if available; fall back to the generated SVG avatar served
    // from this same server — a real fetchable URL that crawlers can download.
    const image = store.logo
      ? store.logo
      : `${process.env.SERVER_URL || `https://dilmart-server.onrender.com`}/store-avatar/${slug}`;

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${title} | DilMart</title>
  <meta name="description" content="${description}" />

  <!-- Open Graph -->
  <meta property="og:type"         content="website" />
  <meta property="og:url"          content="${canonicalUrl}" />
  <meta property="og:title"        content="${title} | DilMart" />
  <meta property="og:description"  content="${description}" />
  <meta property="og:image"        content="${image}" />
  <meta property="og:image:width"  content="200" />
  <meta property="og:image:height" content="200" />
  <meta property="og:site_name"    content="DilMart" />
  <meta property="og:locale"       content="en_ET" />

  <!-- Twitter / X card -->
  <meta name="twitter:card"        content="summary" />
  <meta name="twitter:title"       content="${title} | DilMart" />
  <meta name="twitter:description" content="${description}" />
  <meta name="twitter:image"       content="${image}" />

  <link rel="canonical" href="${canonicalUrl}" />
</head>
<body>
  <a href="${canonicalUrl}">Visit ${title} on DilMart</a>
</body>
</html>`);
  } catch (err) {
    next(err);
  }
});

httpServer.listen(PORT, () => console.log(`Server is now running on port ${PORT}`));
