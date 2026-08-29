/**
 * Lock-screen push test
 * Run: node scripts/test-lock-screen.js
 *
 * Tests BOTH delivery paths:
 *  1. Hybrid payload (webpush.notification + data) — should show on lock screen
 *  2. Checks FCM response for any errors
 */
require("dotenv").config();

const { initializeApp, getApps, cert } = require("firebase-admin/app");
const { getMessaging }                  = require("firebase-admin/messaging");
const mongoose                          = require("mongoose");

async function run() {
  // ── Init Firebase Admin ──────────────────────────────────────────────────
  const projectId   = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey  = (process.env.FIREBASE_PRIVATE_KEY || "")
    .replace(/^["']|["']$/g, "")
    .replace(/\\n/g, "\n");

  if (!projectId || !clientEmail || !privateKey) {
    console.error("Missing FIREBASE_* env vars"); process.exit(1);
  }
  if (getApps().length === 0) {
    initializeApp({ credential: cert({ projectId, clientEmail, privateKey }) });
  }
  console.log("[test] Firebase Admin ready, project:", projectId);

  // ── Get active token ──────────────────────────────────────────────────────
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
  const FCMDevice = require("../models/FCMDevice");
  const device    = await FCMDevice.findOne({ isActive: true }).lean();

  if (!device) {
    console.error("No active FCM token in DB. Enable notifications in the vendor dashboard first.");
    process.exit(1);
  }

  const t = device.token;
  console.log("[test] Active token found:", t.slice(0, 12) + "..." + t.slice(-12));
  console.log("[test] Browser:", device.browser, "| Created:", device.createdAt);

  // ── Build payload ─────────────────────────────────────────────────────────
  const clientBase = (process.env.CLIENT_BASE_URL || "").replace(/\/$/, "");
  const orderUrl   = clientBase
    ? clientBase + "/vendor/orders/test-123"
    : "/vendor/orders/test-123";

  const payload = {
    // data fields — available in the SW push handler and notificationclick
    data: {
      type:          "NEW_ORDER",
      title:         "\uD83C\uDF89 Lock Screen Test",
      body:          "If you see this on your phone lock screen — FCM is working!",
      orderId:       "test-123",
      vendorOrderId: "ORD-TEST",
      url:           orderUrl,
    },
    webpush: {
      headers: {
        TTL:     "60",       // 60 seconds — short TTL so test msgs don't linger
        Urgency: "high",     // force immediate delivery
      },
      // webpush.notification — this is what guarantees lock-screen delivery
      // when the PWA is closed or the phone is locked.
      notification: {
        title: "\uD83C\uDF89 Lock Screen Test",
        body:  "If you see this on your phone lock screen \u2014 FCM is working!",
        icon:  "/icons/notification.jpg",
        badge: "/icons/icon-192x192.png",
        tag:   "lock-screen-test",
        requireInteraction: true,
        data: {
          url:           orderUrl,
          orderId:       "test-123",
          vendorOrderId: "ORD-TEST",
          type:          "NEW_ORDER",
        },
      },
      fcmOptions: { link: orderUrl },
    },
    tokens: [device.token],
  };

  console.log("\n[test] Sending push now...");
  console.log("[test] URL in payload:", orderUrl);

  const result = await getMessaging().sendEachForMulticast(payload);

  console.log("\n[test] FCM response:");
  console.log("  successCount:", result.successCount);
  console.log("  failureCount:", result.failureCount);

  result.responses.forEach((r, i) => {
    if (r.success) {
      console.log("  [OK] messageId:", r.messageId);
    } else {
      console.error("  [FAIL] code:", r.error && r.error.code);
      console.error("  [FAIL] message:", r.error && r.error.message);
    }
  });

  if (result.successCount > 0) {
    console.log("\n[test] Push accepted by Firebase.");
    console.log("  -> Lock your phone NOW and wait 5-10 seconds.");
    console.log("  -> If nothing appears, the issue is phone-side (see notes below).");
    console.log("\n  Phone-side checklist:");
    console.log("  1. Notifications allowed for Chrome/browser in phone Settings?");
    console.log("  2. Battery saver / power mode OFF?");
    console.log("  3. Do Not Disturb OFF?");
    console.log("  4. Chrome background activity allowed in phone Settings?");
    console.log("  5. Chrome NOT force-stopped?");
  }

  await mongoose.disconnect();
  process.exit(0);
}

run().catch(e => { console.error("[test] Fatal:", e.message); process.exit(1); });
