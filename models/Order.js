const mongoose = require("mongoose");

// ── Status history sub-schema ──────────────────────────────────────────────
const StatusHistorySchema = new mongoose.Schema(
  {
    previousStatus: { type: String },
    newStatus:      { type: String, required: true },
    changedBy:      { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    changedByRole:  { type: String, enum: ["vendor", "customer", "admin", "system"] },
    reason:         { type: String, default: null },
    createdAt:      { type: Date, default: Date.now },
  },
  { _id: true }
);

// ── Main order schema ──────────────────────────────────────────────────────
const OrderSchema = new mongoose.Schema(
  {
    // User/Customer info
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    // Vendor/Store info — one vendor per order document
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },

    // Links split orders created from the same checkout/payment
    orderGroupId: {
      type: mongoose.Schema.Types.ObjectId,
      index: true,
    },

    // ── Human-readable order identifiers ──────────────────────────────────
    // Parent order number — same across all sub-orders from the same checkout
    // Format: DM-XXXXX  (e.g. DM-10025)
    parentOrderId: {
      type:  String,
      index: true,
      sparse: true,
    },

    // Per-vendor order number — unique per sub-order
    // Format: ORD-XXXXX  (e.g. ORD-38271)
    vendorOrderId: {
      type:  String,
      index: true,
      sparse: true,
    },

    // Cart reference
    cartId: String,

    // Order items
    cartItems: [
      {
        productId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Product",
        },
        title:    String,
        image:    String,
        price:    String,
        quantity: Number,
        vendorId: mongoose.Schema.Types.ObjectId,
      },
    ],

    // Shipping address
    addressInfo: {
      addressId: String,
      address:   String,
      city:      String,
      pincode:   String,
      phone:     String,
      notes:     String,
    },

    // ── Order status (state machine — see helpers/orderStateMachine.js) ──
    orderStatus: {
      type: String,
      enum: ["pending", "confirmed", "processing", "shipped", "delivered", "cancelled"],
      default: "pending",
    },

    // ── Audit trail ───────────────────────────────────────────────────────
    statusHistory: {
      type: [StatusHistorySchema],
      default: [],
    },

    // ── Milestone timestamps ──────────────────────────────────────────────
    confirmedAt:  { type: Date },
    processedAt:  { type: Date },
    shippedAt:    { type: Date },
    deliveredAt:  { type: Date },

    // ── Shipping info (filled when vendor marks shipped) ──────────────────
    shippingInfo: {
      courierName:    { type: String, default: "" },
      trackingNumber: { type: String, default: "" },
      shippedDate:    { type: Date },
    },

    // ── Payment info ──────────────────────────────────────────────────────
    paymentMethod: String,
    paymentStatus: {
      type: String,
      enum: ["pending", "paid", "failed", "refunded"],
      default: "pending",
    },
    totalAmount: {
      type: Number,
      required: true,
    },

    // Dates
    orderDate: {
      type: Date,
      default: Date.now,
    },
    orderUpdateDate: {
      type: Date,
      default: Date.now,
    },

    // Payment IDs
    paymentId: String,
    payerId:   String,

    // ── Commission snapshot (locked at time of payment) ───────────────────
    // These values are written once when the order is paid and NEVER
    // recalculated from the current global commission rate.
    commissionRate:   { type: Number }, // percentage, e.g. 10 (means 10%)
    commissionAmount: { type: Number }, // ETB deducted as platform fee
    vendorAmount:     { type: Number }, // ETB credited to vendor after commission

    // Customer name (for easy display)
    customerName: String,

    // ── Delivery confirmation (customer-owned) ────────────────────────────
    deliveryConfirmedByCustomer: {
      type: Boolean,
      default: false,
    },
    deliveryConfirmedAt: Date,
    deliveryConfirmedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },

    // ── Escrow ────────────────────────────────────────────────────────────
    escrowReleased:      { type: Boolean, default: false },
    escrowReleasedAt:    { type: Date },
    escrowReleasedBy:    { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    escrowRejected:      { type: Boolean, default: false },
    escrowRejectionNote: { type: String },
    escrowRejectedAt:    { type: Date },
    escrowRejectedBy:    { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  },
  {
    timestamps: true,
  }
);

// ── Indexes ────────────────────────────────────────────────────────────────
OrderSchema.index({ userId: 1, orderStatus: 1 });
OrderSchema.index({ vendorId: 1, orderStatus: 1 });
OrderSchema.index({ orderGroupId: 1 });
OrderSchema.index({ orderDate: -1 });

// Keep orderUpdateDate in sync
OrderSchema.pre("save", function (next) {
  this.orderUpdateDate = new Date();
  next();
});

module.exports = mongoose.model("Order", OrderSchema);
