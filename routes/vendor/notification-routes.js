const express = require("express");
const { authMiddleware } = require("../../controllers/auth/auth-controller");
const { apiRateLimiter } = require("../../middleware/rateLimiter");
const {
  getNotifications,
  getUnreadCount,
  markSingleRead,
  markAllRead,
  deleteAllRead,
  deleteBulk,
  deleteSingle,
} = require("../../controllers/vendor/notification-controller");

const router = express.Router();

// All routes require authentication
router.use(authMiddleware);
router.use(apiRateLimiter);

// GET
router.get("/",             getNotifications);
router.get("/unread-count", getUnreadCount);

// PATCH
router.patch("/read-all",   markAllRead);
router.patch("/:id/read",   markSingleRead);

// DELETE — order matters: specific static paths must come before :id param
router.delete("/read",      deleteAllRead);   // DELETE /read  → clear all read
router.delete("/",          deleteBulk);      // DELETE /       → bulk delete (ids in body)
router.delete("/:id",       deleteSingle);    // DELETE /:id   → single delete

module.exports = router;
