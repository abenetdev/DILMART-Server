const express = require("express");
const { apiRateLimiter } = require("../../middleware/rateLimiter");
const {userMiddleware} = require("../../middleware/auth-middleware");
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
router.use(userMiddleware);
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
