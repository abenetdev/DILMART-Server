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
const vendorFcmRouter      = require("./routes/vendor/fcm-routes");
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
const { initFCM }                = require("./services/fcmService");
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

// Initialize Firebase Admin SDK for FCM push notifications
initFCM();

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
app.use("/api/vendor/fcm-token",     vendorFcmRouter);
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

httpServer.listen(PORT, () => console.log(`Server is now running on port ${PORT}`));
