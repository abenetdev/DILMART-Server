/**
 * Direct FCM Push Test — runs standalone, bypasses the order flow entirely.
 * Run: node scripts/test-push.js
 *
 * What this tests: Firebase Admin → FCM → Chrome push service → SW → notification
 * If this works but orders don't, the problem is in the order/notification pipeline.
 * If this also fails, the problem is in Firebase config, token, or browser.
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
    console.error("ERROR: Firebase env vars missing");
    process.exit(1);
  }

  if (getApps().length === 0) {
    initializeApp({ credential: cert({ projectId, clientEmail, privateKey }) });
  }
  console.log("[test-push] Firebase Admin initialized for project:", projectId);

  // ── Get active FCM token from DB ─────────────────────────────────────────
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
  const FCMDevice = require("../models/FCMDevice");

  const devices = await FCMDevice.find({ isActive: true }).lean();
  console.log("[test-push] Active FCM devices:", devices.length);

  if (!devices.length) {
    console.error("ERROR: No active FCM tokens in DB. Enable notifications in the vendor dashboard first.");
    process.exit(1);
  }

  devices.forEach((d, i) => {
    const t = d.token;
    console.log(`  Device ${i + 1}: ${t.slice(0, 10)}...${t.slice(-10)} | browser: ${d.browser} | vendor: ${d.userId}`);
  });

  // ── Send direct test push ────────────────────────────────────────────────
  const tokens = devices.map((d) => d.token);
  console.log("\n[test-push] Sending test push NOW...");

  const response = await getMessaging().sendEachForMulticast({
    tokens,
    // Data-only — same structure as the real NEW_ORDER push
    data: {
      type:          "NEW_ORDER",
      title:         "Test Push — New Order",
      body:          "If you see this popup, FCM is working correctly!",
      orderId:       "test-123",
      vendorOrderId: "ORD-TEST",
      url:           "/vendor/orders",
    },
    webpush: {
      headers: { TTL: "60", Urgency: "high" },
    },
  });

  console.log("\n[test-push] FCM response:");
  console.log("  successCount:", response.successCount);
  console.log("  failureCount:", response.failureCount);

  response.responses.forEach((r, i) => {
    if (r.success) {
      console.log(`  Token ${i + 1}: SUCCESS — messageId: ${r.messageId}`);
    } else {
      console.error(`  Token ${i + 1}: FAILURE — ${r.error?.code}: ${r.error?.message}`);
    }
  });

  if (response.successCount > 0) {
    console.log("\n[test-push] Push accepted by FCM. Watch Chrome for the notification popup.");
    console.log("  Make sure Chrome is running with the vendor dashboard open.");
    console.log("  Check DevTools → Application → Service Workers for push event logs.");
  }

  await mongoose.disconnect();
  process.exit(0);
}

run().catch((e) => {
  console.error("[test-push] Fatal error:", e.message);
  process.exit(1);
});
