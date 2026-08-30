/**
 * SMS Service — DilMart
 *
 * Actor-agnostic wrapper around the SMS Ethiopia HTTP API.
 *
 * Responsibilities:
 *   - Normalize Ethiopian phone numbers to the format the provider expects
 *   - Send a single SMS to a given MSISDN with a given text
 *   - Expose NO knowledge of vendors, customers, admins, or business events
 *
 * To send an SMS from anywhere in the codebase:
 *
 *   const { sendSMS } = require("../helpers/smsService");
 *
 *   await sendSMS({ msisdn: "+251912345678", text: "Your message here." });
 *
 * Adding a new recipient type (customer, admin, …) in the future requires
 * zero changes to this file — only the caller's logic changes.
 */

const https = require("https");
const http  = require("http");
const { URL } = require("url");

const SMS_ETHIOPIA_ENDPOINT = "https://smsethiopia.com/api/sms/send";

// ── Phone normalization ────────────────────────────────────────────────────

/**
 * Normalize an Ethiopian phone number to the international format
 * SMS Ethiopia expects (e.g. "251912345678" without a leading +).
 *
 * Accepted input formats:
 *   +251912345678   → 251912345678
 *    251912345678   → 251912345678
 *   0912345678      → 251912345678
 *   912345678       → 251912345678
 *
 * Returns null if the number cannot be normalized (empty, wrong length, etc.)
 * so the caller can decide whether to skip sending.
 *
 * @param {string} rawPhone
 * @returns {string|null}
 */
function normalizeEthiopianPhone(rawPhone) {
  if (!rawPhone || typeof rawPhone !== "string") return null;

  // Strip all whitespace, dashes, parentheses
  const stripped = rawPhone.replace(/[\s\-().]+/g, "");

  if (!stripped) return null;

  let digits;

  if (stripped.startsWith("+251")) {
    digits = stripped.slice(1); // remove leading +
  } else if (stripped.startsWith("251")) {
    digits = stripped;
  } else if (stripped.startsWith("0")) {
    digits = "251" + stripped.slice(1);
  } else if (/^\d{9}$/.test(stripped)) {
    // 9-digit local number without leading zero, e.g. 912345678
    digits = "251" + stripped;
  } else {
    digits = stripped;
  }

  // Ethiopian mobile numbers: country code 251 + 9 digits = 12 digits total
  if (!/^\d{12}$/.test(digits)) {
    console.warn(`[smsService] Cannot normalize phone number: "${rawPhone}"`);
    return null;
  }

  return digits;
}

// ── Core send function ─────────────────────────────────────────────────────

/**
 * Send a single SMS via SMS Ethiopia.
 *
 * @param {Object} params
 * @param {string} params.msisdn  - Recipient phone number (any Ethiopian format)
 * @param {string} params.text    - Message body
 * @returns {Promise<{ success: boolean, response?: any, error?: string }>}
 */
async function sendSMS({ msisdn, text }) {
  const apiKey = process.env.SMS_ETHIOPIA_KEY;

  if (!apiKey) {
    const msg = "[smsService] SMS_ETHIOPIA_KEY is not set — skipping SMS send.";
    console.warn(msg);
    return { success: false, error: msg };
  }

  const normalized = normalizeEthiopianPhone(msisdn);
  if (!normalized) {
    const msg = `[smsService] Invalid or empty phone number "${msisdn}" — skipping SMS send.`;
    console.warn(msg);
    return { success: false, error: msg };
  }

  if (!text || typeof text !== "string" || !text.trim()) {
    const msg = "[smsService] Empty SMS text — skipping SMS send.";
    console.warn(msg);
    return { success: false, error: msg };
  }

  const payload = JSON.stringify({ msisdn: normalized, text: text.trim() });

  return new Promise((resolve) => {
    const parsedUrl = new URL(SMS_ETHIOPIA_ENDPOINT);
    const transport = parsedUrl.protocol === "https:" ? https : http;

    const options = {
      hostname: parsedUrl.hostname,
      port:     parsedUrl.port || (parsedUrl.protocol === "https:" ? 443 : 80),
      path:     parsedUrl.pathname + parsedUrl.search,
      method:   "POST",
      headers: {
        "Content-Type":   "application/json",
        "Content-Length": Buffer.byteLength(payload),
        "KEY":            apiKey,
      },
    };

    const req = transport.request(options, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          let parsed = body;
          try { parsed = JSON.parse(body); } catch (_) { /* keep raw string */ }
          console.log(`[smsService] SMS sent to ${normalized} — status ${res.statusCode}`);
          resolve({ success: true, response: parsed });
        } else {
          const errMsg = `[smsService] SMS Ethiopia returned HTTP ${res.statusCode}: ${body}`;
          console.error(errMsg);
          resolve({ success: false, error: errMsg });
        }
      });
    });

    req.on("error", (err) => {
      const errMsg = `[smsService] Network error sending SMS to ${normalized}: ${err.message}`;
      console.error(errMsg);
      resolve({ success: false, error: errMsg }); // resolve, not reject — callers must not throw
    });

    req.setTimeout(10000, () => {
      req.destroy();
      const errMsg = `[smsService] Timeout sending SMS to ${normalized}`;
      console.error(errMsg);
      resolve({ success: false, error: errMsg });
    });

    req.write(payload);
    req.end();
  });
}

module.exports = { sendSMS, normalizeEthiopianPhone };
