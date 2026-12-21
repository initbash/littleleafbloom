'use strict';
// Security helpers: response headers (with a per-request CSP nonce), rate limiting
// and validation of in-site redirect targets.
const crypto = require('crypto');

/* ---------------- headers ---------------- */

function headers(req, res, next) {
  const nonce = crypto.randomBytes(16).toString('base64');
  res.locals.cspNonce = nonce;
  res.set({
    'Content-Security-Policy': [
      "default-src 'self'",
      `script-src 'self' 'nonce-${nonce}'`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      "font-src 'self'",
      "media-src 'self'",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
      // Checkout posts to this site, which then redirects to Stripe.
      "form-action 'self' https://checkout.stripe.com"
    ].join('; '),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(self "https://checkout.stripe.com")',
    'Cross-Origin-Opener-Policy': 'same-origin'
  });
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
}

// Uploaded files are served with a sandbox policy so that even a disguised file
// cannot run scripts on this site.
function sandboxFiles(req, res, next) {
  res.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox");
  next();
}

/* ---------------- rate limiting ---------------- */

// Sliding-window counter kept in memory. `hit(key)` records an attempt; `blocked(key)`
// says whether the limit is reached. Old entries are pruned so memory stays bounded.
function limiter({ max, windowMs }) {
  const map = new Map();
  const live = (key, now) => (map.get(key) || []).filter(t => now - t < windowMs);
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of map) {
      const kept = v.filter(t => now - t < windowMs);
      if (kept.length) map.set(k, kept); else map.delete(k);
    }
  }, Math.min(windowMs, 10 * 60 * 1000)).unref();
  return {
    blocked(key) { return live(key, Date.now()).length >= max; },
    hit(key) {
      if (map.size > 50000) map.clear();
      const now = Date.now();
      const a = live(key, now); a.push(now); map.set(key, a);
    },
    reset(key) { map.delete(key); }
  };
}

/* ---------------- redirects ---------------- */

// Only plain paths on this site: "/x". Rejects "//host", "/\host", schemes and control characters.
function isLocalPath(p) {
  p = String(p || '');
  return /^\/(?![/\\])/.test(p) && !/[\\\u0000-\u001f\u007f]/.test(p) && p.length <= 500;
}
function localPath(p, fallback) { return isLocalPath(p) ? p : fallback; }

module.exports = { headers, sandboxFiles, limiter, isLocalPath, localPath };
