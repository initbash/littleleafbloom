'use strict';
const path = require('path');
const fs = require('fs');
const express = require('express');
const bcrypt = require('bcryptjs');
const store = require('../lib/store');
const util = require('../lib/util');
const db = require('../lib/db');
const crypto = require('crypto');
const security = require('../lib/security');

const router = express.Router();

// Pages with personal data must not be stored by the browser or shared caches.
router.use(['/account', '/order', '/dl'], (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
const FILES = require('../lib/paths').FILES;

/* ---------------- order page + downloads ---------------- */

router.get('/order/:token', (req, res, next) => {
  const order = store.orderByToken(req.params.token);
  if (!order) return next();
  const library = store.libraryForOrders([order]);
  res.render('order', { title: `Order ${order.number} · Little Leaf Bloom`, order, library, justPlaced: req.session.lastOrder === order.accessToken });
});

// GET /dl/:token/:productId/:fileId[?play=1]
// The order access token proves purchase; files are never served statically.
router.get('/dl/:token/:productId/:fileId', (req, res, next) => {
  const order = store.orderByToken(req.params.token);
  if (!order || order.status !== 'paid') return res.status(403).render('pages/message', { title: 'Download unavailable', message: 'This order is not paid or the link is invalid.' });
  if (!store.entitledProductIds(order).includes(req.params.productId)) return next();
  const p = store.productById(req.params.productId);
  if (store.isComingSoon(p)) return res.status(403).render('pages/message', { title: 'Coming soon', message: 'This title is coming soon. It will be available to download here once it launches.' });
  const f = p && (p.files || []).find(x => x.id === req.params.fileId);
  if (!f) return next();
  const full = path.join(FILES, f.stored);
  if (!full.startsWith(FILES + path.sep) || !fs.existsSync(full)) return next();
  if (!req.headers.range || req.headers.range.startsWith('bytes=0-')) {
    order.downloads = (order.downloads || 0) + 1;
    db.save();
  }
  const inline = req.query.play === '1' || req.query.view === '1';
  res.set('Cache-Control', 'private, no-store');
  if (inline) {
    // Type comes from the stored file's extension (checked at upload), never from the
    // browser-reported type or the editable download name. Sandboxed like all uploads.
    res.type(path.extname(f.stored));
    res.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox");
    res.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(f.name)}`);
    return res.sendFile(full);
  }
  res.download(full, f.name);
});

/* ---------------- customer accounts ---------------- */

const loginTries = security.limiter({ max: 10, windowMs: 15 * 60 * 1000 });     // per IP + email
const loginByEmail = security.limiter({ max: 30, windowMs: 15 * 60 * 1000 });   // per email, any IP
const loginByIp = security.limiter({ max: 60, windowMs: 15 * 60 * 1000 });      // per IP, any email
const signups = security.limiter({ max: 20, windowMs: 60 * 60 * 1000 });        // new accounts per IP per hour

function newCsrf(req) { req.session.csrf = crypto.randomBytes(18).toString('base64url'); }

function mergeCartOnLogin(req, customer) {
  const guest = store.cartById(req.session.cartId);
  const saved = db.data.carts.find(c => c.customerId === customer.id && !c.convertedOrderId && c !== guest);
  if (guest && !guest.convertedOrderId) {
    guest.customerId = customer.id;
    if (saved) {
      for (const i of saved.items) if (!guest.items.some(g => g.productId === i.productId)) guest.items.push(i);
      db.data.carts = db.data.carts.filter(c => c !== saved);
    }
  } else if (saved) {
    req.session.cartId = saved.id;
  }
  db.save();
}

router.get('/account', (req, res) => {
  const c = res.locals.customer;
  if (!c) return res.render('account-login', { title: 'Sign in · Little Leaf Bloom', mode: req.query.mode === 'register' ? 'register' : 'login', form: {}, errors: [], next: req.query.next || '', claim: String(req.query.claim || '') });
  const orders = store.ordersForCustomer(c.id);
  const library = store.libraryForOrders(orders);
  res.render('account', { title: 'My Library · Little Leaf Bloom', orders, library });
});

function safeNext(n) { return security.localPath(n, '/account'); }

router.post('/account/login', async (req, res) => {
  const email = util.normEmail(req.body.email);
  const key = req.ip + ':' + email;
  const render = (errors, status) => res.status(status || 400).render('account-login', { title: 'Sign in · Little Leaf Bloom', mode: 'login', form: { email }, errors, next: req.body.next || '', claim: req.body.claim || '' });
  if (loginTries.blocked(key) || loginByEmail.blocked(email) || loginByIp.blocked(req.ip)) return render(['Too many attempts. Wait 15 minutes and try again.'], 429);
  const c = store.customerByEmail(email);
  if (!c || !c.passwordHash || !(await bcrypt.compare(String(req.body.password || '').slice(0, 200), c.passwordHash))) {
    loginTries.hit(key); loginByEmail.hit(email); loginByIp.hit(req.ip);
    return render(['Email or password is incorrect. If you checked out as a guest, create an account with the same email to see your purchases.']);
  }
  loginTries.reset(key);
  newCsrf(req);
  req.session.cid = c.id;
  c.lastSeen = new Date().toISOString();
  const claim = store.orderByToken(String(req.body.claim || ''));
  if (claim && claim.customerId === c.id) { claim.linkedToAccount = true; db.save(); }
  mergeCartOnLogin(req, c);
  res.redirect(safeNext(req.body.next));
});

router.post('/account/register', async (req, res) => {
  const form = {
    name: String(req.body.name || '').trim().slice(0, 100),
    email: util.normEmail(req.body.email).slice(0, 200),
    phone: String(req.body.phone || '').trim().slice(0, 30),
    marketing: req.body.marketing === 'on'
  };
  const password = String(req.body.password || '');
  const errors = [];
  if (!form.name) errors.push('Enter your name.');
  if (!util.validEmail(form.email)) errors.push('Enter a valid email address.');
  if (!util.validPhone(form.phone)) errors.push('Enter a valid phone number.');
  if (password.length < 8) errors.push('Password must be at least 8 characters.');
  if (password.length > 200) errors.push('Password is too long (200 characters max).');
  if (signups.blocked(req.ip)) errors.push('Too many new accounts from your connection. Try again in an hour.');
  const existing = store.customerByEmail(form.email);
  if (existing && existing.passwordHash) errors.push('An account with this email already exists. Sign in instead.');
  if (errors.length) return res.status(400).render('account-login', { title: 'Create account · Little Leaf Bloom', mode: 'register', form, errors, next: req.body.next || '', claim: req.body.claim || '' });
  let c = existing;
  if (c) {
    // Guest who checked out before: keep the contact details captured at purchase.
    if (!c.name) c.name = form.name;
    if (!c.phone) c.phone = form.phone;
  } else {
    c = store.upsertCustomer(form);
  }
  c.passwordHash = await bcrypt.hash(password, 10);
  signups.hit(req.ip);
  newCsrf(req);
  if (form.marketing) store.setMarketing(c, true, 'signup');
  // Registering from an order page: the private order link proves ownership of that order.
  const claim = store.orderByToken(String(req.body.claim || ''));
  if (claim && claim.customerId === c.id) claim.linkedToAccount = true;
  db.save();
  req.session.cid = c.id;
  mergeCartOnLogin(req, c);
  const gifts = store.grantNewMemberGifts(c);
  if (gifts.length) {
    req.flash('ok', 'Welcome! ' + gifts.map(g => g.title).join(', ') + (gifts.length > 1 ? ' are' : ' is') + ' now in your library, free.');
    return res.redirect(safeNext(req.body.next));
  }
  res.redirect(safeNext(req.body.next));
});

router.post('/account/profile', (req, res) => {
  const c = res.locals.customer;
  if (!c) return res.redirect('/account');
  const name = String(req.body.name || '').trim().slice(0, 100);
  const phone = String(req.body.phone || '').trim().slice(0, 30);
  if (name) c.name = name;
  if (util.validPhone(phone)) c.phone = phone;
  if (req.body.marketingShown === '1') store.setMarketing(c, req.body.marketing === 'on', 'account');
  db.save();
  req.flash('ok', 'Profile saved.');
  res.redirect('/account');
});

router.post('/account/logout', (req, res) => {
  req.session.cid = null;
  req.session.cartId = null;
  newCsrf(req);
  res.redirect('/');
});

/* ---------------- static content pages ---------------- */

const PAGES = {
  'about': 'About Us',
  'contact': 'Contact Us',
  'faq': 'Help & FAQ',
  'parents-guide': "Parents' Guide",
  'terms': 'Terms of Service',
  'privacy': 'Privacy Policy'
};
router.get('/:page(about|contact|faq|parents-guide|terms|privacy)', (req, res) => {
  res.render('pages/' + req.params.page, { title: PAGES[req.params.page] + ' · Little Leaf Bloom', heading: PAGES[req.params.page] });
});
router.get('/how-it-works', (req, res) => res.redirect('/#how-it-works'));

module.exports = router;
