const mongoose = require("mongoose");
const Notification = require("../../models/Notification");
const { getUserId } = require("../../helpers/vendor");

// ── Helpers ────────────────────────────────────────────────────────────────

function buildRecipientFilter(vendorId) {
  const oid = mongoose.Types.ObjectId.isValid(vendorId)
    ? new mongoose.Types.ObjectId(vendorId)
    : null;
  const conditions = [{ recipientId: vendorId }];
  if (oid) conditions.push({ recipientId: oid });
  return conditions.length === 1 ? conditions[0] : { $or: conditions };
}

function buildDateFilter(dateFilter) {
  if (!dateFilter) return null;
  const now = new Date();
  if (dateFilter === "today") {
    const start = new Date(now.setHours(0, 0, 0, 0));
    return { createdAt: { $gte: start } };
  }
  if (dateFilter === "this_week") {
    const start = new Date(now);
    start.setDate(start.getDate() - start.getDay());
    start.setHours(0, 0, 0, 0);
    return { createdAt: { $gte: start } };
  }
  if (dateFilter === "this_month") {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    return { createdAt: { $gte: start } };
  }
  return null;
}

// ── GET /api/vendor/notifications ─────────────────────────────────────────
const getNotifications = async (req, res) => {
  try {
    const vendorId = getUserId(req);
    if (!vendorId) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const {
      status,     // "all" | "read" | "unread"
      type,       // "NEW_ORDER" | ...
      dateFilter, // "today" | "this_week" | "this_month"
      page  = 1,
      limit = 20,
    } = req.query;

    const pageNum  = Math.max(1, parseInt(page, 10)  || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
    const skip     = (pageNum - 1) * limitNum;

    const andConditions = [buildRecipientFilter(vendorId)];

    if (status === "read")   andConditions.push({ isRead: true });
    if (status === "unread") andConditions.push({ isRead: false });
    if (type && type !== "all") andConditions.push({ type });

    const dateQ = buildDateFilter(dateFilter);
    if (dateQ) andConditions.push(dateQ);

    const query =
      andConditions.length === 1 ? andConditions[0] : { $and: andConditions };

    const [notifications, total, unreadCount] = await Promise.all([
      Notification.find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
      Notification.countDocuments(query),
      Notification.countDocuments({
        ...buildRecipientFilter(vendorId),
        isRead: false,
      }),
    ]);

    res.status(200).json({
      success: true,
      data: {
        notifications,
        unreadCount,
        pagination: {
          page:       pageNum,
          limit:      limitNum,
          total,
          totalPages: Math.ceil(total / limitNum),
        },
      },
    });
  } catch (e) {
    console.error("getNotifications:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── GET /api/vendor/notifications/unread-count ────────────────────────────
const getUnreadCount = async (req, res) => {
  try {
    const vendorId = getUserId(req);
    if (!vendorId) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const unreadCount = await Notification.countDocuments({
      ...buildRecipientFilter(vendorId),
      isRead: false,
    });

    res.status(200).json({ success: true, data: { unreadCount } });
  } catch (e) {
    console.error("getUnreadCount:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── PATCH /api/vendor/notifications/:id/read ──────────────────────────────
const markSingleRead = async (req, res) => {
  try {
    const vendorId = getUserId(req);
    if (!vendorId) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid notification id" });
    }

    const notification = await Notification.findOneAndUpdate(
      { _id: id, ...buildRecipientFilter(vendorId) },
      { isRead: true },
      { new: true }
    );

    if (!notification) {
      return res.status(404).json({ success: false, message: "Notification not found" });
    }

    res.status(200).json({ success: true, data: notification });
  } catch (e) {
    console.error("markSingleRead:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── PATCH /api/vendor/notifications/read-all ──────────────────────────────
const markAllRead = async (req, res) => {
  try {
    const vendorId = getUserId(req);
    if (!vendorId) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const result = await Notification.updateMany(
      { ...buildRecipientFilter(vendorId), isRead: false },
      { isRead: true }
    );

    res.status(200).json({
      success: true,
      message: `${result.modifiedCount} notification(s) marked as read`,
      data: { modifiedCount: result.modifiedCount },
    });
  } catch (e) {
    console.error("markAllRead:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── DELETE /api/vendor/notifications/read ─────────────────────────────────
// Must be registered BEFORE /:id to avoid route conflict
const deleteAllRead = async (req, res) => {
  try {
    const vendorId = getUserId(req);
    if (!vendorId) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const result = await Notification.deleteMany({
      ...buildRecipientFilter(vendorId),
      isRead: true,
    });

    res.status(200).json({
      success: true,
      message: `${result.deletedCount} read notification(s) cleared`,
      data: { deletedCount: result.deletedCount },
    });
  } catch (e) {
    console.error("deleteAllRead:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── DELETE /api/vendor/notifications (bulk) ───────────────────────────────
const deleteBulk = async (req, res) => {
  try {
    const vendorId = getUserId(req);
    if (!vendorId) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const { notificationIds } = req.body;
    if (!Array.isArray(notificationIds) || notificationIds.length === 0) {
      return res.status(400).json({ success: false, message: "notificationIds array is required" });
    }

    const validIds = notificationIds.filter((id) => mongoose.Types.ObjectId.isValid(id));
    if (validIds.length === 0) {
      return res.status(400).json({ success: false, message: "No valid notification ids provided" });
    }

    // Security: only delete notifications that belong to this vendor
    const result = await Notification.deleteMany({
      _id: { $in: validIds },
      ...buildRecipientFilter(vendorId),
    });

    res.status(200).json({
      success: true,
      message: `${result.deletedCount} notification(s) deleted`,
      data: { deletedCount: result.deletedCount },
    });
  } catch (e) {
    console.error("deleteBulk:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── DELETE /api/vendor/notifications/:id ──────────────────────────────────
const deleteSingle = async (req, res) => {
  try {
    const vendorId = getUserId(req);
    if (!vendorId) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid notification id" });
    }

    const notification = await Notification.findOneAndDelete({
      _id: id,
      ...buildRecipientFilter(vendorId),
    });

    if (!notification) {
      return res.status(404).json({ success: false, message: "Notification not found" });
    }

    res.status(200).json({ success: true, message: "Notification deleted" });
  } catch (e) {
    console.error("deleteSingle:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

module.exports = {
  getNotifications,
  getUnreadCount,
  markSingleRead,
  markAllRead,
  deleteAllRead,
  deleteBulk,
  deleteSingle,
};
