const mongoose = require("mongoose");
const { RETURN_STATUSES } = require("../helpers/returnStateMachine");

const EvidenceSchema = new mongoose.Schema({
  fileUrl:    { type: String, required: true },
  fileType:   { type: String, default: "image" },
  fileSize:   { type: Number, default: 0 },
  uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  createdAt:  { type: Date, default: Date.now },
}, { _id: true });

const TimelineSchema = new mongoose.Schema({
  actorId:     { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  actorRole:   { type: String, enum: ["customer", "vendor", "admin", "system"] },
  action:      { type: String, required: true },
  description: { type: String, default: "" },
  metadata:    { type: mongoose.Schema.Types.Mixed, default: {} },
  createdAt:   { type: Date, default: Date.now },
}, { _id: true });

const ShipmentSchema = new mongoose.Schema({
  courier:        { type: String, default: "" },
  trackingNumber: { type: String, default: "" },
  shippedAt:      { type: Date },
  receivedAt:     { type: Date },
  shippingCost:   { type: Number, default: 0 },
  paidBy:         { type: String, enum: ["customer", "vendor", "platform"], default: "customer" },
}, { _id: false });

const ReturnRequestSchema = new mongoose.Schema({
  orderId:      { type: mongoose.Schema.Types.ObjectId, ref: "Order",   required: true },
  customerId:   { type: mongoose.Schema.Types.ObjectId, ref: "User",    required: true },
  vendorId:     { type: mongoose.Schema.Types.ObjectId, ref: "User",    required: true },

  reason: {
    type: String,
    enum: ["wrong_product","damaged_product","defective_product","not_as_described","missing_parts","not_delivered","other"],
    required: true,
  },
  description:          { type: String, required: true, maxlength: 2000 },
  requestedResolution:  { type: String, enum: ["refund", "replacement"], required: true },

  // Financial
  requestedAmount:  { type: Number, required: true, min: 0 },
  approvedAmount:   { type: Number, default: null },
  refundedAmount:   { type: Number, default: 0 },
  changeOfMindDeduction: { type: Boolean, default: false },

  // Status
  status: { type: String, enum: RETURN_STATUSES, default: "requested", index: true },

  // Vendor decision
  vendorDecision:         { type: String, enum: ["approved","rejected", null], default: null },
  vendorDecisionReason:   { type: String, default: "" },
  vendorDecisionAt:       { type: Date },
  vendorResponseDeadline: { type: Date },

  // Admin decision
  adminDecision:       { type: String, enum: ["approved","rejected","partial", null], default: null },
  adminDecisionReason: { type: String, default: "" },
  adminDecisionAt:     { type: Date },
  adminId:             { type: mongoose.Schema.Types.ObjectId, ref: "User" },

  // Deadlines
  returnDeadline: { type: Date },  // when customer must ship back by (after approval)

  // Sub-documents
  evidence: { type: [EvidenceSchema], default: [] },
  timeline: { type: [TimelineSchema], default: [] },
  shipment: { type: ShipmentSchema,   default: () => ({}) },

  resolvedAt: { type: Date },
}, { timestamps: true });

ReturnRequestSchema.index({ customerId: 1, status: 1 });
ReturnRequestSchema.index({ vendorId: 1,   status: 1 });
ReturnRequestSchema.index({ orderId: 1 },  { unique: true }); // one active return per order

module.exports = mongoose.model("ReturnRequest", ReturnRequestSchema);
