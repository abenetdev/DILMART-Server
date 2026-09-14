const rateLimit = require("express-rate-limit");
const { ipKeyGenerator } = require("express-rate-limit");

// ─────────────────────────────────────────────────────────────────────────────
// InspectableMemoryStore
// ─────────────────────────────────────────────────────────────────────────────
// Drop-in express-rate-limit store that also exposes getStatus(key, max) for
// read-only inspection without incrementing the counter.
//
// express-rate-limit store contract (v6/v7):
//   async init(options)
//   async increment(key)  → { totalHits, resetTime }
//   async decrement(key)
//   async resetKey(key)
//   async resetAll()
// ─────────────────────────────────────────────────────────────────────────────
class InspectableMemoryStore {
  constructor() {
    // Map<string, { count: number, resetTime: Date, timer: Timeout }>
    this._hits    = new Map();
    this.windowMs = 0; // populated by init()
  }

  async init(options) {
    this.windowMs = options.windowMs;
  }

  _getOrCreate(key) {
    if (!this._hits.has(key)) {
      const resetTime = new Date(Date.now() + this.windowMs);
      const timer     = setTimeout(() => this._hits.delete(key), this.windowMs);
      if (timer.unref) timer.unref(); // don't block process exit
      this._hits.set(key, { count: 0, resetTime, timer });
    }
    return this._hits.get(key);
  }

  async increment(key) {
    const rec = this._getOrCreate(key);
    rec.count += 1;
    return { totalHits: rec.count, resetTime: rec.resetTime };
  }

  async decrement(key) {
    const rec = this._hits.get(key);
    if (rec && rec.count > 0) rec.count -= 1;
  }

  async resetKey(key) {
    const rec = this._hits.get(key);
    if (rec) { clearTimeout(rec.timer); this._hits.delete(key); }
  }

  async resetAll() {
    for (const rec of this._hits.values()) clearTimeout(rec.timer);
    this._hits.clear();
  }

  // ── Read-only public API ──────────────────────────────────────────────────
  // Returns the current state for a key WITHOUT touching the counter.
  // Used by GET /api/auth/rate-limit-status so the frontend can query the
  // real remaining time after a page refresh without consuming a request slot.
  //
  // Returns: { limited: boolean, remainingSeconds: number }
  getStatus(key, max) {
    const rec = this._hits.get(key);
    if (!rec) return { limited: false, remainingSeconds: 0 };

    const remainingMs      = Math.max(0, rec.resetTime.getTime() - Date.now());
    const remainingSeconds = Math.ceil(remainingMs / 1000);
    const limited          = rec.count >= max && remainingMs > 0;

    return { limited, remainingSeconds: limited ? remainingSeconds : 0 };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Store registry
// ─────────────────────────────────────────────────────────────────────────────
// One InspectableMemoryStore per action name, held at module level so the
// status endpoint reaches the exact same object the middleware uses.
const authStores = new Map();

function getAuthStore(action) {
  if (!authStores.has(action)) authStores.set(action, new InspectableMemoryStore());
  return authStores.get(action);
}

// ─────────────────────────────────────────────────────────────────────────────
// createAuthLimiter(action)
// ─────────────────────────────────────────────────────────────────────────────
// Produces an express-rate-limit middleware whose key is scoped to
// `${action}:${ip}` so every endpoint has its own independent counter.
// 429 handler returns remainingSeconds calculated server-side.
//
// Usage:
//   router.post("/login", createAuthLimiter("login"), loginUser);
// ─────────────────────────────────────────────────────────────────────────────
const AUTH_MAX    = 5;
const AUTH_WINDOW = 15 * 60 * 1000; // 15 minutes

const createAuthLimiter = (action) => {
  const store = getAuthStore(action);

  return rateLimit({
    windowMs:        AUTH_WINDOW,
    max:             AUTH_MAX,
    standardHeaders: true,
    legacyHeaders:   false,
    store,
    // Independent key per action + normalized IP (ipKeyGenerator handles
    // IPv6 normalization so ::ffff:x.x.x.x users can't bypass the limit)
    keyGenerator: (req) => `${action}:${ipKeyGenerator(req)}`,
    handler: (req, res) => {
      const key    = `${action}:${ipKeyGenerator(req)}`;
      const status = store.getStatus(key, AUTH_MAX);
      res.status(429).json({
        success:          false,
        message:          "Too many attempts. Please try again later.",
        remainingSeconds: status.remainingSeconds,
      });
    },
  });
};

// ─────────────────────────────────────────────────────────────────────────────
// clearRateLimit(action, ip)
// ─────────────────────────────────────────────────────────────────────────────
// Removes the rate-limit record for a specific action + IP so the window
// resets immediately. Call this after a successful authentication to ensure
// a previously limited endpoint is no longer shown as limited to the user.
//
// Only the named action's state is cleared — all other endpoints remain
// completely independent and unaffected.
//
// Usage (after successful login or Google auth):
//   clearRateLimit("login", ipKeyGenerator(req));
const clearRateLimit = (action, ip) => {
  const store = authStores.get(action);
  if (!store) return;
  store.resetKey(`${action}:${ip}`);
};
// ─────────────────────────────────────────────────────────────────────────────
// getRateLimitStatus(action, ip)
// ─────────────────────────────────────────────────────────────────────────────
// Read-only lookup for GET /api/auth/rate-limit-status.
// Does NOT increment any counter.
// Returns { limited: boolean, remainingSeconds: number }.
const getRateLimitStatus = (action, ip) => {
  const store = authStores.get(action);
  if (!store) return { limited: false, remainingSeconds: 0 };
  return store.getStatus(`${action}:${ip}`, AUTH_MAX);
};
// ─────────────────────────────────────────────────────────────────────────────

const paymentRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max:      5,
  standardHeaders: true,
  legacyHeaders:   false,
  handler: (req, res) => {
    res.status(429).json({
      success:    false,
      message:    "Too many payment attempts, please try again later",
      retryAfter: Math.ceil((req.rateLimit.resetTime - Date.now()) / 1000),
      resetAt:    req.rateLimit.resetTime,
    });
  },
});

const apiRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max:      200,
  standardHeaders: true,
  legacyHeaders:   false,
  handler: (req, res) => {
    res.status(429).json({
      success:    false,
      message:    "Too many requests, please try again later",
      retryAfter: Math.ceil((req.rateLimit.resetTime - Date.now()) / 1000),
      resetAt:    req.rateLimit.resetTime,
    });
  },
});

module.exports = {
  paymentRateLimiter,
  apiRateLimiter,
  createAuthLimiter,
  getRateLimitStatus,
  clearRateLimit,
};
