const mongoose = require("mongoose");
const { initializePayment, verifyPayment, verifyWebhookSignature } = require("../../helpers/chapa");
const Order   = require("../../models/Order");
const Cart    = require("../../models/Cart");
const Product = require("../../models/Product");
const Store   = require("../../models/Store");
const { creditOrderEarnings } = require("../vendor/wallet-controller");
const { calculateCommission }  = require("../../helpers/commissionHelper");
const { notifyNewOrder } = require("../../services/notificationService");
const { validateTransition, applyTransition } = require("../../helpers/orderStateMachine");

// ── ID generators ─────────────────────────────────────────────────────────

// Generates a collision-resistant 5-digit number using time + random
function generateOrderSeq() {
  const timePart   = Date.now() % 90000;       // last 5 significant digits of ms
  const randomPart = Math.floor(Math.random() * 1000);
  return String(10000 + ((timePart + randomPart) % 90000));
}

async function generateParentOrderId() {
  let id, exists = true;
  while (exists) {
    id = `DM-${generateOrderSeq()}`;
    exists = await Order.exists({ parentOrderId: id });
  }
  return id;
}

async function generateVendorOrderId() {
  let id, exists = true;
  while (exists) {
    id = `ORD-${generateOrderSeq()}`;
    exists = await Order.exists({ vendorOrderId: id });
  }
  return id;
}

// ── Helpers ────────────────────────────────────────────────────────────────

function lineTotal(item) {
  return parseFloat(item.price) * item.quantity;
}

function groupItemsByVendor(items) {
  const groups = new Map();
  for (const item of items) {
    const vid = item.vendorId?.toString();
    if (!vid) continue;
    if (!groups.has(vid)) groups.set(vid, []);
    groups.get(vid).push(item);
  }
  return groups;
}

function buildCheckoutTxRef(orderGroupId) {
  return `checkout-${orderGroupId.toString()}-${Date.now()}`;
}

function parseTxRef(txRef) {
  if (!txRef) return { type: null };

  if (txRef.startsWith("checkout-")) {
    const parts = txRef.split("-");
    return { type: "group", orderGroupId: parts[1] };
  }

  if (txRef.startsWith("order-")) {
    const parts = txRef.split("-");
    return { type: "single", orderId: parts[1] };
  }

  return { type: null };
}

async function findOrdersForVerification({ orderGroupId, orderId }) {
  if (orderGroupId) {
    return Order.find({ orderGroupId }).sort({ createdAt: 1 });
  }

  if (orderId) {
    const order = await Order.findById(orderId);
    if (!order) return [];
    if (order.orderGroupId) {
      return Order.find({ orderGroupId: order.orderGroupId }).sort({ createdAt: 1 });
    }
    return [order];
  }

  return [];
}

async function confirmPaidOrders(orders, payerReference) {
  const alreadyPaid = orders.every((o) => o.paymentStatus === "paid");
  if (alreadyPaid) return { alreadyPaid: true };

  let cartIdToDelete = null;

  for (const order of orders) {
    if (order.paymentStatus === "paid") continue;

    order.paymentStatus   = "paid";
    order.payerId         = payerReference || "";
    order.orderUpdateDate = new Date();

    // Use state machine to move pending → confirmed
    const { applyTransition: apply } = require("../../helpers/orderStateMachine");
    apply(order, "confirmed", { changedByRole: "system", reason: "Payment confirmed" });

    for (const item of order.cartItems) {
      const product = await Product.findById(item.productId);
      if (!product) continue;
      const qty = item.quantity;
      product.stock      = Math.max(0, (product.stock      ?? 0) - qty);
      product.totalStock = Math.max(0, (product.totalStock ?? 0) - qty);
      await product.save();
    }

    const vendorTotal = order.cartItems.reduce((sum, item) => sum + lineTotal(item), 0);

    // ── Lock commission into the Order at payment time ────────────────────
    // This rate is frozen forever — admin changing it later does NOT affect
    // this order's stored commissionRate/commissionAmount/vendorAmount.
    if (order.vendorId && vendorTotal > 0) {
      const breakdown = await calculateCommission(vendorTotal);
      order.commissionRate   = breakdown.commissionRate;   // percentage, e.g. 10
      order.commissionAmount = breakdown.commissionAmount; // ETB
      order.vendorAmount     = breakdown.vendorAmount;     // ETB

      await order.save();

      // Credit vendor wallet using the same pre-calculated breakdown
      await creditOrderEarnings(order.vendorId.toString(), vendorTotal, order._id.toString(), breakdown);
    } else {
      await order.save();
    }

    // ── Fire vendor notification (non-blocking) ──────────────────────────
    if (order.vendorId) {
      // Use vendorOrderId (ORD-XXXXX) so the reference matches the vendor
      // dashboard's order list. Falls back to last-6 of _id for legacy orders
      // that pre-date the vendorOrderId field.
      const orderNumber  = order.vendorOrderId || order._id.toString().slice(-6).toUpperCase();
      const customerName = order.customerName || "a customer";
      notifyNewOrder({
        vendorId:     order.vendorId.toString(),
        orderId:      order._id.toString(),
        orderNumber,
        amount:       vendorTotal,
        customerName,
      }).catch((err) => console.error("notifyNewOrder error:", err));
    }

    if (order.cartId) cartIdToDelete = order.cartId;
  }

  if (cartIdToDelete) {
    await Cart.findByIdAndDelete(cartIdToDelete);
  }

  return { alreadyPaid: false };
}

async function cancelOrders(orders) {
  for (const order of orders) {
    order.orderStatus     = "cancelled";
    order.paymentStatus = "failed";
    order.orderUpdateDate = new Date();
    await order.save();
  }
}

// ── POST /api/shop/order/create ───────────────────────────────────────────
const createOrder = async (req, res) => {
  try {
    const {
      userId, cartItems, addressInfo, totalAmount,
      cartId, customerEmail, customerFirstName, customerLastName,
    } = req.body;

    if (!userId || !cartItems?.length || totalAmount === undefined) {
      return res.status(400).json({
        success: false,
        message: "userId, cartItems, and totalAmount are required",
      });
    }

    const enrichedItems = await Promise.all(
      cartItems.map(async (item) => {
        const product = await Product.findById(item.productId).select("storeId").lean();
        return {
          ...item,
          vendorId: product?.storeId || null,
        };
      })
    );

    const itemsWithoutVendor = enrichedItems.filter((item) => !item.vendorId);
    if (itemsWithoutVendor.length > 0) {
      return res.status(400).json({
        success: false,
        message: "Some products are not linked to a vendor store",
      });
    }

    const vendorGroups = groupItemsByVendor(enrichedItems);
    const computedTotal = enrichedItems.reduce((sum, item) => sum + lineTotal(item), 0);

    if (Math.abs(computedTotal - Number(totalAmount)) > 0.01) {
      return res.status(400).json({
        success: false,
        message: "Order total mismatch. Please refresh and try again.",
      });
    }

    const orderGroupId = new mongoose.Types.ObjectId();
    const customerName =
      `${customerFirstName || ""} ${customerLastName || ""}`.trim() || "Customer";

    // Generate one parent order ID shared by all sub-orders from this checkout
    const parentOrderId = await generateParentOrderId();

    const createdOrders = [];

    for (const [vendorId, items] of vendorGroups.entries()) {
      const vendorTotal = items.reduce((sum, item) => sum + lineTotal(item), 0);
      const vendorOrderId = await generateVendorOrderId();

      const order = new Order({
        userId,
        vendorId,
        orderGroupId,
        parentOrderId,
        vendorOrderId,
        cartId,
        cartItems: items,
        addressInfo,
        orderStatus:   "pending",
        paymentMethod: "chapa",
        paymentStatus: "pending",
        totalAmount:   vendorTotal,
        orderDate:       new Date(),
        orderUpdateDate: new Date(),
        customerName,
      });

      await order.save();
      createdOrders.push(order);
    }

    const txRef = buildCheckoutTxRef(orderGroupId);
    await Order.updateMany({ orderGroupId }, { paymentId: txRef });

    const chapaData = await initializePayment({
      amount:      totalAmount,
      email:       customerEmail     || "customer@example.com",
      firstName:   customerFirstName || "Customer",
      lastName:    customerLastName  || "",
      txRef,
      description: createdOrders.length > 1
        ? `Checkout (${createdOrders.length} stores) #${orderGroupId.toString().slice(-6)}`
        : `Order #${createdOrders[0]._id.toString().slice(-6)}`,
    });

    if (chapaData.status !== "success") {
      await cancelOrders(createdOrders);
      return res.status(502).json({
        success: false,
        message: "Chapa payment initialization failed",
        detail:  chapaData,
      });
    }

    res.status(201).json({
      success:      true,
      checkoutUrl:  chapaData.data.checkout_url,
      orderGroupId: orderGroupId.toString(),
      orderId:      createdOrders[0]._id,
      orderIds:     createdOrders.map((o) => o._id),
      txRef,
    });
  } catch (e) {
    console.error("createOrder error:", e.response?.data || e.message);
    res.status(500).json({ success: false, message: e.message || "Something went wrong" });
  }
};

// ── POST /api/shop/order/verify ───────────────────────────────────────────
const verifyOrder = async (req, res) => {
  try {
    const { txRef, orderId, orderGroupId } = req.body;

    if (!txRef) {
      return res.status(400).json({
        success: false,
        message: "txRef is required",
      });
    }

    const orders = await findOrdersForVerification({ orderGroupId, orderId });
    if (!orders.length) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    if (orders.every((o) => o.paymentStatus === "paid")) {
      return res.status(200).json({
        success: true,
        message: "Order already confirmed",
        data:    orders,
      });
    }

    const verifyData = await verifyPayment(txRef);
    const paid = verifyData.status === "success" &&
                 verifyData.data?.status === "success";

    if (!paid) {
      await cancelOrders(orders.filter((o) => o.paymentStatus !== "paid"));
      return res.status(400).json({
        success: false,
        message: "Payment not completed",
        detail:  verifyData,
      });
    }

    await confirmPaidOrders(orders, verifyData.data?.reference || "");

    res.status(200).json({
      success: true,
      message: orders.length > 1
        ? `${orders.length} vendor orders confirmed successfully`
        : "Order confirmed successfully",
      data: orders,
    });
  } catch (e) {
    console.error("verifyOrder error:", e.response?.data || e.message);
    res.status(500).json({
      success: false,
      message: e.message || "Something went wrong",
    });
  }
};

// ── POST /api/shop/order/chapa-webhook ────────────────────────────────────
const chapaWebhook = async (req, res) => {
  try {
    const { trx_ref, status } = req.body;
    const signature = req.headers["x-chapa-signature"];

    console.log("Chapa webhook received:", req.body);

    // Verify webhook signature
    const webhookSecret = process.env.CHAPA_WEBHOOK_SECRET;
    if (webhookSecret) {
      const isValid = verifyWebhookSignature(req.body, signature, webhookSecret);
      if (!isValid) {
        console.error("Invalid webhook signature");
        return res.status(401).json({ success: false, message: "Invalid signature" });
      }
    }

    if (!trx_ref) {
      return res.status(400).json({ success: false, message: "No trx_ref" });
    }

    const parsed = parseTxRef(trx_ref);
    let orders = [];

    if (parsed.type === "group") {
      orders = await Order.find({ orderGroupId: parsed.orderGroupId });
    } else if (parsed.type === "single") {
      const order = await Order.findById(parsed.orderId);
      if (order) {
        orders = order.orderGroupId
          ? await Order.find({ orderGroupId: order.orderGroupId })
          : [order];
      }
    }

    if (!orders.length) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    if (status === "success") {
      await confirmPaidOrders(orders, trx_ref);
      console.log(`Checkout ${parsed.orderGroupId || parsed.orderId} confirmed via webhook`);
    } else if (status === "failed" || status === "cancelled") {
      await cancelOrders(orders.filter((o) => o.paymentStatus !== "paid"));
      console.log(`Checkout ${parsed.orderGroupId || parsed.orderId} cancelled via webhook`);
    }

    res.status(200).json({ success: true });
  } catch (e) {
    console.error("chapaWebhook error:", e.message);
    res.status(200).json({ success: false, message: e.message });
  }
};

// ── GET /api/shop/order/list/:userId ──────────────────────────────────────
// Returns orders grouped by orderGroupId so the customer sees one "checkout"
// per purchase, even when multiple vendors are involved.
const getAllOrdersByUser = async (req, res) => {
  try {
    const { userId } = req.params;
    const orders = await Order.find({ userId }).sort({ orderDate: -1 });

    // Group sub-orders by orderGroupId into parent "checkout" objects.
    // If an order has no orderGroupId (legacy), treat its own _id as the group key.
    const groupMap = new Map();

    for (const order of orders) {
      const groupKey = order.orderGroupId
        ? order.orderGroupId.toString()
        : order._id.toString();

      if (!groupMap.has(groupKey)) {
        groupMap.set(groupKey, {
          orderGroupId:  groupKey,
          parentOrderId: order.parentOrderId || null,
          // Use the oldest sub-order's _id as the canonical "orderId" for detail lookups
          _id:           order._id,
          orderDate:     order.orderDate,
          addressInfo:   order.addressInfo,
          paymentMethod: order.paymentMethod,
          paymentStatus: order.paymentStatus,
          paymentId:     order.paymentId,
          customerName:  order.customerName,
          totalAmount:   0,
          subOrders:     [],
        });
      }

      const group = groupMap.get(groupKey);
      group.totalAmount += order.totalAmount;
      group.subOrders.push({
        _id:            order._id,
        vendorId:       order.vendorId,
        vendorOrderId:  order.vendorOrderId || null,
        orderStatus:    order.orderStatus,
        totalAmount:    order.totalAmount,
        cartItems:      order.cartItems,
        shippingInfo:   order.shippingInfo,
        deliveryConfirmedByCustomer: order.deliveryConfirmedByCustomer,
        escrowReleased: order.escrowReleased,
        createdAt:      order.createdAt,
      });

      // Bubble up: if any sub-order is newer, update the group date
      if (order.orderDate > group.orderDate) {
        group.orderDate = order.orderDate;
      }
    }

    // Derive an overall status for the group (worst-case bubble up)
    const statusPriority = {
      pending: 0, confirmed: 1, processing: 2,
      shipped: 3, delivered: 4, cancelled: 5,
    };

    const groups = Array.from(groupMap.values()).map((group) => {
      // Overall status = the "least advanced" non-cancelled status
      const nonCancelled = group.subOrders.filter((s) => s.orderStatus !== "cancelled");
      if (nonCancelled.length === 0) {
        group.orderStatus = "cancelled";
      } else {
        const minStatus = nonCancelled.reduce((min, s) =>
          statusPriority[s.orderStatus] < statusPriority[min]
            ? s.orderStatus
            : min,
          nonCancelled[0].orderStatus
        );
        group.orderStatus = minStatus;
      }

      // ── Order ID resolution ──────────────────────────────────────────────
      // Multi-vendor checkout: show the shared parent ID (DM-XXXXX)
      // Single-vendor checkout: show that vendor's own order ID (ORD-XXXXX)
      // Legacy fallback: ORD- + last 8 chars of the groupId ObjectId
      const isMultiVendor = group.subOrders.length > 1;
      if (isMultiVendor) {
        group.displayOrderId = group.parentOrderId
          || `ORD-${group.orderGroupId.toString().slice(-8).toUpperCase()}`;
      } else {
        group.displayOrderId = group.subOrders[0]?.vendorOrderId
          || `ORD-${group.orderGroupId.toString().slice(-8).toUpperCase()}`;
      }

      return group;
    });

    res.status(200).json({ success: true, data: groups });
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, message: "Some error occurred" });
  }
};

// ── GET /api/shop/order/details/:id ───────────────────────────────────────
// :id can be an Order _id OR an orderGroupId.
// Always returns all sub-orders for the group so the customer sees everything.
const getOrderDetails = async (req, res) => {
  try {
    const { id } = req.params;

    // Try to find by orderGroupId first (the id passed from grouped list view)
    let subOrders = await Order.find({ orderGroupId: id }).sort({ createdAt: 1 });

    // If nothing found, try as a single order _id (legacy / single-vendor checkout)
    if (!subOrders.length) {
      const single = await Order.findById(id);
      if (!single) {
        return res.status(404).json({ success: false, message: "Order not found" });
      }
      // If this order belongs to a group, return the full group
      if (single.orderGroupId) {
        subOrders = await Order.find({ orderGroupId: single.orderGroupId }).sort({ createdAt: 1 });
      } else {
        subOrders = [single];
      }
    }

    if (!subOrders.length) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    const first = subOrders[0];
    const groupKey = first.orderGroupId
      ? first.orderGroupId.toString()
      : first._id.toString();

    const totalAmount = subOrders.reduce((sum, o) => sum + o.totalAmount, 0);
    const allItems    = subOrders.flatMap((o) => o.cartItems);

    // Fetch store names for all vendor IDs in this group
    const vendorIds = subOrders.map((o) => o.vendorId).filter(Boolean);
    const stores    = await Store.find({ ownerId: { $in: vendorIds } })
      .select("ownerId storeName slug logo")
      .lean();
    const storeMap  = {};
    stores.forEach((s) => { storeMap[s.ownerId.toString()] = s; });

    const statusPriority = {
      pending: 0, confirmed: 1, processing: 2,
      shipped: 3, delivered: 4, cancelled: 5,
    };
    const nonCancelled = subOrders.filter((s) => s.orderStatus !== "cancelled");
    const overallStatus = nonCancelled.length === 0
      ? "cancelled"
      : nonCancelled.reduce((min, s) =>
          statusPriority[s.orderStatus] < statusPriority[min]
            ? s.orderStatus
            : min,
          nonCancelled[0].orderStatus
        );

    const grouped = {
      _id:          groupKey,
      orderGroupId: groupKey,
      parentOrderId: first.parentOrderId || null,
      orderDate:    first.orderDate,
      addressInfo:  first.addressInfo,
      paymentMethod: first.paymentMethod,
      paymentStatus: first.paymentStatus,
      paymentId:    first.paymentId,
      customerName: first.customerName,
      totalAmount,
      orderStatus:  overallStatus,
      cartItems:    allItems,         // flat list for legacy detail view
      subOrders:    subOrders.map((o) => {
        const store = storeMap[o.vendorId?.toString()] || null;
        return {
          _id:          o._id,
          vendorId:     o.vendorId,
          vendorOrderId: o.vendorOrderId || null,
          storeName:    store?.storeName || null,
          storeSlug:    store?.slug      || null,
          storeLogo:    store?.logo      || null,
          orderStatus:  o.orderStatus,
          totalAmount:  o.totalAmount,
          cartItems:    o.cartItems,
          shippingInfo: o.shippingInfo,
          deliveryConfirmedByCustomer: o.deliveryConfirmedByCustomer,
          deliveryConfirmedAt:  o.deliveryConfirmedAt,
          escrowReleased:       o.escrowReleased,
          statusHistory:        o.statusHistory,
          createdAt:    o.createdAt,
        };
      }),
    };

    // ── Order ID resolution (same logic as list endpoint) ──────────────────
    // Multi-vendor: use the shared parent ID (DM-XXXXX)
    // Single-vendor: use that vendor's own order ID (ORD-XXXXX)
    const isMultiVendor = grouped.subOrders.length > 1;
    grouped.displayOrderId = isMultiVendor
      ? (grouped.parentOrderId || `ORD-${groupKey.slice(-8).toUpperCase()}`)
      : (grouped.subOrders[0]?.vendorOrderId || `ORD-${groupKey.slice(-8).toUpperCase()}`);

    res.status(200).json({ success: true, data: grouped });
  } catch (e) {
    console.error(e);
    res.status(500).json({ success: false, message: "Some error occurred" });
  }
};

// ── POST /api/shop/order/confirm-delivery/:id ─────────────────────────────
const confirmDeliveryByCustomer = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id;

    const order = await Order.findById(id);
    if (!order) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    // Security: only the customer who placed this order can confirm
    if (order.userId.toString() !== userId) {
      return res.status(403).json({ success: false, message: "Not your order" });
    }

    if (order.paymentStatus !== "paid") {
      return res.status(400).json({
        success: false,
        message: "You can only confirm delivery for paid orders",
      });
    }

    if (order.deliveryConfirmedByCustomer) {
      return res.status(400).json({
        success: false,
        message: "You have already confirmed delivery for this order",
      });
    }

    if (order.escrowReleased) {
      return res.status(400).json({
        success: false,
        message: "Funds for this order have already been released",
      });
    }

    // Validate via state machine (shipped → delivered, customer actor)
    const check = validateTransition(order.orderStatus, "delivered", "customer");
    if (!check.valid) {
      return res.status(check.statusCode).json({ success: false, message: check.message });
    }

    applyTransition(order, "delivered", {
      changedBy:     userId,
      changedByRole: "customer",
      reason:        "Customer confirmed receipt",
    });

    order.deliveryConfirmedByCustomer = true;
    order.deliveryConfirmedAt         = new Date();
    order.deliveryConfirmedBy         = userId;

    await order.save();

    res.status(200).json({
      success: true,
      message: "Thank you! Your confirmation has been recorded.",
      data: order,
    });
  } catch (e) {
    console.error("confirmDeliveryByCustomer:", e);
    res.status(500).json({ success: false, message: "Server error" });
  }
};

// ── POST /api/shop/order/reinitialize ─────────────────────────────────────
// Lets a customer resume a checkout that was abandoned before payment.
// Security: verifies the authenticated user owns the orders, that the group
// is still pending, and that no sub-order has already been paid.
// Idempotent: calling it multiple times is safe — each call just generates
// a fresh Chapa checkout URL without creating duplicate order documents.
const reinitializePayment = async (req, res) => {
  try {
    const userId       = req.user?.id;
    const { orderGroupId } = req.body;

    if (!orderGroupId) {
      return res.status(400).json({ success: false, message: "orderGroupId is required" });
    }

    // Fetch all sub-orders for this group
    const orders = await Order.find({ orderGroupId }).sort({ createdAt: 1 });
    if (!orders.length) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    // Verify ownership — every sub-order must belong to this user
    const allOwned = orders.every((o) => o.userId?.toString() === userId?.toString());
    if (!allOwned) {
      return res.status(403).json({ success: false, message: "Unauthorised" });
    }

    // If already paid, return success — no need to re-pay
    if (orders.every((o) => o.paymentStatus === "paid")) {
      return res.status(200).json({
        success: false,
        alreadyPaid: true,
        message: "This order has already been paid.",
      });
    }

    // Reject if any sub-order has been cancelled
    const anyCancelled = orders.some((o) => o.orderStatus === "cancelled");
    if (anyCancelled) {
      return res.status(400).json({
        success: false,
        message: "This order has been cancelled and cannot be resumed.",
      });
    }

    // Reject if not in a resumable state
    const anyPending = orders.some((o) => o.paymentStatus === "pending" && o.orderStatus === "pending");
    if (!anyPending) {
      return res.status(400).json({
        success: false,
        message: "This order is not eligible for payment resumption.",
      });
    }

    // Re-compute total from stored order data (never trust client for amount)
    const totalAmount = orders.reduce((sum, o) => sum + o.totalAmount, 0);

    // Generate a fresh txRef — Chapa sessions expire, so we always issue a new one
    const newTxRef = buildCheckoutTxRef(new mongoose.Types.ObjectId(orderGroupId));

    // Persist the new txRef on all sub-orders before calling Chapa
    await Order.updateMany({ orderGroupId }, { paymentId: newTxRef });

    // Pull customer info from the first sub-order
    const firstName = orders[0].customerName?.split(" ")[0] || "Customer";
    const lastName  = orders[0].customerName?.split(" ").slice(1).join(" ") || "";

    // Re-initialize with Chapa
    const chapaData = await initializePayment({
      amount:      totalAmount,
      email:       req.user?.email || "customer@example.com",
      firstName,
      lastName,
      txRef:       newTxRef,
      description: orders.length > 1
        ? `Resume checkout (${orders.length} stores) #${orderGroupId.toString().slice(-6)}`
        : `Resume order #${orders[0]._id.toString().slice(-6)}`,
    });

    if (chapaData.status !== "success") {
      return res.status(502).json({
        success: false,
        message: "Could not resume payment. Please try again.",
      });
    }

    res.status(200).json({
      success:      true,
      checkoutUrl:  chapaData.data.checkout_url,
      orderGroupId: orderGroupId.toString(),
      orderId:      orders[0]._id,
      txRef:        newTxRef,
    });
  } catch (e) {
    console.error("reinitializePayment:", e.response?.data || e.message);
    res.status(500).json({ success: false, message: "Something went wrong. Please try again." });
  }
};

module.exports = {
  createOrder,
  verifyOrder,
  chapaWebhook,
  getAllOrdersByUser,
  getOrderDetails,
  confirmDeliveryByCustomer,
  reinitializePayment,
};
