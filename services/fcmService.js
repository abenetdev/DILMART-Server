/**
 * FCM Service — Firebase Cloud Messaging (server-side)
 *
 * Responsibilities:
 *  1. Initialize Firebase Admin SDK once at server startup.
 *  2. Look up all active FCM tokens for a vendor.
 *  3. Send a NEW_ORDER_RECEIVED push to every active vendor device.
 *  4. Mark tokens invalid when FCM reports them as unregistered.
 *
 * IMPORTANT CONSTRAINTS (per spec):
 *  - FCM is fired ONLY for recipientRole === "vendor" AND type === "NEW_ORDER".
 *  - FCM errors MUST NOT propagate to the caller — they are fire-and-forget.
 *  - Sensitive data (customer info, payment details, auth tokens) must NEVER
 *    appear in the FCM payload — only the minimum needed for navigation.
 *  - Firebase Admin credentials must NEVER be exposed to the frontend.
 *
 * Configuration (environment variables, server-side only):
 *  FIREBASE_PROJECT_ID      — Firebase project ID
 *  FIREBASE_CLIENT_EMAIL    — Service account client_email
 *  FIREBASE_PRIVATE_KEY     — Service account private_key (PEM, newlines as \n)
 *
 * If any of the three variables are absent the service degrades gracefully:
 * sends are skipped and a one-time warning is logged at startup.
 */

const {
  initializeApp,
  getApps,
  getApp,
  cert,
} = require("firebase-admin/app");
const { getMessaging } = require("firebase-admin/messaging");
const FCMDevice = require("../models/FCMDevice");

// ── Initialisation ─────────────────────────────────────────────────────────

let _messagingReady = false;

/**
 * Call once from server.js after environment variables have been loaded.
 * Safe to call multiple times — subsequent calls are no-ops.
 */
function initFCM() {
  if (_messagingReady) return;

  const projectId    = process.env.FIREBASE_PROJECT_ID;
  const clientEmail  = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey   = process.env.FIREBASE_PRIVATE_KEY;

  if (!projectId || !clientEmail || !privateKey) {
    console.warn(
      "[FCM] Firebase Admin credentials not configured. " +
      "Set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY " +
      "to enable vendor push notifications."
    );
    return;
  }

  // Avoid re-initializing if another part of the app already called initializeApp()
  if (getApps().length === 0) {
    // Normalize the private key — handle three common .env storage formats:
    //   1. Quoted:      "-----BEGIN...-----\n..."   (dotenv keeps the quotes)
    //   2. Unquoted:    -----BEGIN...-----\n...     (literal \n sequences)
    //   3. Real newlines already in place
    const normalizedKey = privateKey
      .replace(/^["']|["']$/g, "")   // strip surrounding " or ' if present
      .replace(/\\n/g, "\n");         // convert literal \n → real newlines

    initializeApp({
      credential: cert({
        projectId,
        clientEmail,
        privateKey: normalizedKey,
      }),
    });
  }

  _messagingReady = true;
  console.log("[FCM] Firebase Admin SDK initialized.");
}

// ── Core send function ─────────────────────────────────────────────────────

/**
 * Send a NEW_ORDER_RECEIVED FCM notification to all active devices of a
 * vendor. Invalid tokens are deactivated automatically.
 *
 * This function NEVER throws — all errors are caught and logged so that
 * a push failure cannot affect the payment/order flow.
 *
 * @param {object} params
 * @param {string} params.vendorId      - Vendor User._id (string)
 * @param {string} params.orderId       - Order._id (string) — for deep-link
 * @param {string} params.vendorOrderId - Human-readable order ref (ORD-XXXXX)
 * @param {number} [params.amount]      - Order total in ETB
 * @param {string} [params.customerName] - Customer display name
 */
async function sendNewOrderNotification({ vendorId, orderId, vendorOrderId, amount, customerName }) {
  if (!_messagingReady) {
    // FCM not configured — silent skip, no error thrown
    return;
  }

  // ── 1. Fetch all active tokens for this vendor ───────────────────────────
  let devices;
  try {
    devices = await FCMDevice.find({ userId: vendorId, isActive: true }).lean();
  } catch (err) {
    console.error("[FCM] Failed to fetch device tokens for vendor", vendorId, err.message);
    return;
  }

  if (!devices.length) {
    // Vendor has no registered devices — nothing to do
    return;
  }

  const tokens = devices.map((d) => d.token);

  // ── 2. Build the FCM message payload ─────────────────────────────────────
  //
  // IMPORTANT — DATA-ONLY message (no top-level notification: {} field):
  //
  // When a web-push message contains a notification field (either at the top
  // level or inside webpush.notification), the BROWSER handles the display
  // natively and bypasses the service-worker push event handler entirely.
  // Our sw.js push handler would never be called, so no notification appears.
  //
  // By sending a DATA-ONLY message we guarantee the push event fires in sw.js,
  // which then calls self.registration.showNotification() with the full DilMart
  // branding, deep-link data, and requireInteraction.
  //
  // All values in data: {} MUST be strings — FCM rejects non-string values.
  //
  // URL: we send an ABSOLUTE URL so the SW notificationclick handler opens the
  // correct domain in both dev and production. CLIENT_BASE_URL is already set
  // in server/.env (e.g. https://dilmart-client.vercel.app).
  // Fallback: if the env var is missing the SW will use its own origin instead.
  const clientBase  = (process.env.CLIENT_BASE_URL || "").replace(/\/$/, "");
  const orderPath   = `/vendor/orders/${orderId}`;
  const absoluteUrl = clientBase ? `${clientBase}${orderPath}` : orderPath;

  // ── Build a rich, human-readable notification body ───────────────────────
  // Include vendorOrderId and amount when available so the vendor immediately
  // knows which order arrived and its value without opening the app.
  // customerName is intentionally omitted from the system notification body
  // to keep it concise and avoid showing customer PII in OS lock screens.
  let notifBody = "You have a new order waiting for confirmation.";
  if (vendorOrderId && amount) {
    notifBody = `Order #${vendorOrderId} · ${Number(amount).toLocaleString("en-ET")} ETB`;
  } else if (vendorOrderId) {
    notifBody = `Order #${vendorOrderId} is ready for confirmation.`;
  } else if (amount) {
    notifBody = `New order · ${Number(amount).toLocaleString("en-ET")} ETB`;
  }

  const message = {
    // DATA-ONLY fields for the SW push handler and notificationclick deep-link.
    // These are always present regardless of foreground/background state.
    data: {
      type:          "NEW_ORDER",
      title:         "\uD83C\uDF89 New Order Received",
      body:          notifBody,
      orderId:       orderId       ? String(orderId)       : "",
      vendorOrderId: vendorOrderId ? String(vendorOrderId) : "",
      amount:        amount        ? String(amount)        : "",
      url:           absoluteUrl,
    },
    webpush: {
      headers: {
        TTL:     "86400",
        // "high" urgency tells the push service to deliver immediately,
        // even when the device is in battery-saving mode or the screen is off.
        Urgency: "high",
      },
      // ── webpush.notification — REQUIRED for lock-screen delivery ──────────
      // When a PWA is closed/killed on Android (or the phone is locked),
      // Chrome's background task manager classifies data-only messages as
      // low priority and may delay or drop them entirely to save battery.
      //
      // Adding webpush.notification upgrades the message to "notification
      // message" priority, which guarantees the OS wakes up and shows it on
      // the lock screen — exactly like TikTok, Snapchat, or SMS.
      //
      // Behaviour by scenario:
      //  • PWA closed / phone locked → OS shows this notification directly
      //    from the push infrastructure. SW push event may or may not fire.
      //  • PWA open in foreground    → onMessage() in useFCM.js intercepts
      //    the message first; SW push event does NOT fire → no OS popup.
      //    The Socket.IO NewOrderToast handles the in-app display instead.
      //  • PWA backgrounded (tab open, not focused) → SW push event fires,
      //    SW calls showNotification() with full DilMart branding.
      //    webpush.notification acts as a fallback in case SW fails.
      //
      // The data: {} fields above are always available to the notificationclick
      // handler regardless of which path displayed the notification.
      notification: {
        title: "\uD83C\uDF89 New Order Received",
        body:  notifBody,
        icon:  "/icons/notification.jpg",
        badge: "/icons/icon-192x192.png",
        image: "/icons/notification.jpg",
        tag:   `new-order-${orderId}`,
        // requireInteraction keeps the notification visible until dismissed.
        // Supported on desktop Chrome; mobile OSes handle persistence natively.
        requireInteraction: true,
        // vibrate: subtle pulse on Android when notification arrives
        vibrate: [200, 100, 200],
        // data nested inside notification is passed to notificationclick
        data: {
          url:          absoluteUrl,
          orderId:      orderId       ? String(orderId)       : "",
          vendorOrderId: vendorOrderId ? String(vendorOrderId) : "",
          type:         "NEW_ORDER",
        },
      },
      fcmOptions: {
        // Deep-link used by FCM infrastructure as the click action
        link: absoluteUrl,
      },
    },
    tokens,
  };

  // ── 3. Send via FCM multicast ────────────────────────────────────────────
  let response;
  try {
    response = await getMessaging().sendEachForMulticast(message);
  } catch (err) {
    console.error("[FCM] sendEachForMulticast failed:", err.message);
    return;
  }

  console.log(
    `[FCM] NEW_ORDER sent to vendor ${vendorId}: ` +
    `${response.successCount} success, ${response.failureCount} failure`
  );

  // ── 4. Deactivate invalid tokens ─────────────────────────────────────────
  // Iterate responses 1-to-1 with the tokens array.
  // Deactivate tokens that FCM reports as unregistered or invalid so we do
  // not keep sending to dead registrations.
  if (response.failureCount > 0) {
    const deactivatePromises = response.responses.map(async (resp, idx) => {
      if (resp.success) return;

      const errorCode = resp.error?.code || "";
      const isInvalid =
        errorCode === "messaging/registration-token-not-registered" ||
        errorCode === "messaging/invalid-registration-token"        ||
        errorCode === "messaging/invalid-argument";

      if (isInvalid) {
        const deadToken = tokens[idx];
        try {
          await FCMDevice.updateOne(
            { userId: vendorId, token: deadToken },
            { isActive: false }
          );
          console.log(`[FCM] Deactivated stale token for vendor ${vendorId}`);
        } catch (dbErr) {
          console.error("[FCM] Failed to deactivate token:", dbErr.message);
        }
      } else {
        // Log other transient errors but do not deactivate
        console.warn(
          `[FCM] Send failed for token[${idx}] vendor ${vendorId}:`,
          errorCode, resp.error?.message
        );
      }
    });

    // Wait for all deactivation writes before the function exits
    await Promise.allSettled(deactivatePromises);
  }
}

module.exports = {
  initFCM,
  sendNewOrderNotification,
};
