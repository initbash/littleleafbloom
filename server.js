'use strict';
require('./lib/env');

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cookieSession = require('cookie-session');

const db = require('./lib/db');
const util = require('./lib/util');
const store = require('./lib/store');
const stripe = require('./lib/stripe');
const seed = require('./lib/seed');
const security = require('./lib/security');
const mailer = require('./lib/mailer');
const backup = require('./lib/backup');
const adminreset = require('./lib/adminreset');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

// Session secret: from .env, or generated once and kept in data/.
function sessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const f = path.join(db.DATA_DIR, 'session.secret');
  fs.mkdirSync(db.DATA_DIR, { recursive: true });
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'));
  return fs.readFileSync(f, 'utf8').trim();
}

const paths = require('./lib/paths');
for (const d of [paths.COVERS, paths.PREVIEWS, paths.FILES]) {
  fs.mkdirSync(d, { recursive: true });
}
seed.run();
store.onPaid(order => mailer.sendOrderConfirmation(order));

// Versioned asset URLs (?v=<file modified time>) so browsers never use an outdated cached CSS/JS file.
app.locals.asset = (url) => {
  try {
    const t = fs.statSync(path.join(__dirname, 'public', url)).mtimeMs;
    return url + '?v=' + Math.round(t).toString(36);
  } catch (e) { return url; }
};

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
// Only trust X-Forwarded-* headers when the site really runs behind a proxy (set TRUST_PROXY=1).
// Trusting them otherwise would let anyone fake their IP address and dodge login limits.
app.set('trust proxy', process.env.TRUST_PROXY ? (Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY) : false);
app.disable('x-powered-by');

app.use(security.headers);

// Health check for the host (no session, no database work).
app.get('/healthz', (req, res) => res.type('text').send('ok'));

let proxyWarned = false;
app.use((req, res, next) => {
  if (!proxyWarned && !app.get('trust proxy') && req.get('x-forwarded-for')) {
    proxyWarned = true;
    console.warn('Requests arrive through a proxy. Set TRUST_PROXY=1 in .env so login limits see real visitor addresses.');
  }
  next();
});

// Stripe webhook needs the raw body, so it is mounted before the body parsers.
app.post('/stripe/webhook', express.raw({ type: 'application/json', limit: '1mb' }), require('./routes/webhook'));

app.use('/fonts/quicksand', express.static(path.join(__dirname, 'node_modules/@fontsource/quicksand/files'), { maxAge: '30d' }));
app.use('/fonts/outfit', express.static(path.join(__dirname, 'node_modules/@fontsource/outfit/files'), { maxAge: '30d' }));
app.use('/fonts/inter', express.static(path.join(__dirname, 'node_modules/@fontsource/inter/files'), { maxAge: '30d' }));
app.use('/vendor/gsap', express.static(path.join(__dirname, 'node_modules/gsap/dist'), { maxAge: '30d' }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));
app.use('/uploads', security.sandboxFiles);
app.use('/uploads/covers', express.static(paths.COVERS, { maxAge: '1h' }));
app.use('/uploads/previews', express.static(paths.PREVIEWS, { maxAge: '1h' }));

app.use(express.urlencoded({ extended: false, limit: '2mb' }));
app.use(express.json({ limit: '1mb' }));
app.use(cookieSession({
  name: 'llb.sid',
  keys: [sessionSecret()],
  maxAge: 30 * 24 * 60 * 60 * 1000,
  httpOnly: true,
  sameSite: 'lax',
  secure: process.env.COOKIE_SECURE === 'true'
}));

// CSRF token per session; checked on every state-changing request.
app.use((req, res, next) => {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(18).toString('base64url');
  res.locals.csrf = req.session.csrf;
  next();
});

function checkCsrf(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const t = (req.body && req.body._csrf) || req.get('x-csrf-token');
  if (t && t === req.session.csrf) return next();
  res.status(403);
  if (req.xhr || req.get('accept') === 'application/json') return res.json({ error: 'Session expired. Reload the page.' });
  return res.render('pages/message', { title: 'Session expired', message: 'Your session expired. Go back, reload the page and try again.' });
}
app.locals.checkCsrf = checkCsrf;

// Shared template locals.
app.use((req, res, next) => {
  Object.assign(res.locals, {
    util,
    money: util.money,
    CATEGORIES: util.CATEGORIES,
    path: req.path,
    query: req.query,
    customer: req.session.cid ? store.customerById(req.session.cid) : null,
    stripeEnabled: stripe.enabled(),
    comingSoon: store.categoryComingSoon,
    isComingSoon: store.isComingSoon,
    giftProducts: store.giftProducts,
    announcement: store.settings().announcement,
    flash: req.session.flash || null
  });
  if (req.session.cid && !res.locals.customer) req.session.cid = null;
  req.session.flash = null;
  const cart = store.getCart(req, false);
  res.locals.cartCount = store.cartLines(cart).length;
  if (cart) { cart.lastSeen = new Date().toISOString(); }
  req.flash = (type, text) => { req.session.flash = { type, text }; };
  next();
});

app.use('/admin', require('./routes/admin'));
app.use(checkCsrf);
app.use('/', require('./routes/shop'));
app.use('/', require('./routes/account'));

app.use((req, res) => {
  res.status(404).render('pages/message', { title: 'Page not found', message: 'That page does not exist.' });
});

app.use((err, req, res, next) => {
  console.error(err);
  const message = err.expose ? err.message : 'An unexpected error happened. Try again.';
  res.status(err.status || 500);
  res.render('pages/message', { title: 'Something went wrong', message }, (renderErr, html) => {
    if (renderErr) return res.type('text').send(message);
    res.send(html);
  });
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Little Leaf Bloom running at http://localhost:${PORT}`);
    console.log(`Admin dashboard:            http://localhost:${PORT}/admin`);
    console.log(stripe.enabled() ? 'Payments: Stripe' : 'Payments: TEST MODE (no STRIPE_SECRET_KEY set, orders are not charged)');
    if (!stripe.enabled() && !stripe.testCheckoutAllowed()) console.warn('WARNING: SITE_URL is https but STRIPE_SECRET_KEY is empty. Paid checkout is switched off until a key is set.');
    console.log(mailer.configured() ? `Email: sending from ${mailer.from()}` : 'Email: not set up (order emails are saved to data/outbox instead of being sent)');
    console.log(backup.remoteConfigured() ? 'Backups: daily, off-site + local' : 'Backups: daily, local only (data/backups). Set up off-site storage in .env');
    mailer.startRetries();
    backup.start();
    adminreset.start();
    if (/^https:/i.test(process.env.SITE_URL || '') && process.env.COOKIE_SECURE !== 'true') console.warn('WARNING: SITE_URL is https. Set COOKIE_SECURE=true in .env.');
  });
}

module.exports = app;
