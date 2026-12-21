'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const bcrypt = require('bcryptjs');

const db = require('../lib/db');
const util = require('../lib/util');
const discounts = require('../lib/discounts');
const store = require('../lib/store');
const stripe = require('../lib/stripe');
const security = require('../lib/security');
const mailer = require('../lib/mailer');
const backup = require('../lib/backup');

const router = express.Router();
const DIRS = {
  cover: require('../lib/paths').COVERS,
  preview: require('../lib/paths').PREVIEWS,
  files: require('../lib/paths').FILES
};

const COVER_EXT = ['.jpg', '.jpeg', '.png', '.webp', '.gif'];
const PREVIEW_EXT = ['.mp3', '.m4a', '.ogg', '.wav', '.pdf', '.jpg', '.jpeg', '.png', '.webp'];
const FILE_EXT = ['.pdf', '.epub', '.mobi', '.mp3', '.m4a', '.m4b', '.aac', '.ogg', '.wav', '.flac', '.zip', '.png', '.jpg', '.jpeg'];

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, file.fieldname === 'cover' ? DIRS.cover : file.fieldname === 'preview' ? DIRS.preview : DIRS.files),
    filename: (req, file, cb) => cb(null, Date.now() + '-' + crypto.randomBytes(6).toString('hex') + path.extname(file.originalname).toLowerCase())
  }),
  limits: { fileSize: 4 * 1024 * 1024 * 1024, files: 30 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const allowed = file.fieldname === 'cover' ? COVER_EXT : file.fieldname === 'preview' ? PREVIEW_EXT : FILE_EXT;
    if (!allowed.includes(ext)) {
      const e = new Error(`File type ${ext || '(none)'} is not allowed for ${file.fieldname}.`);
      e.status = 400; e.expose = true;
      return cb(e);
    }
    cb(null, true);
  }
}).fields([{ name: 'cover', maxCount: 1 }, { name: 'preview', maxCount: 1 }, { name: 'files', maxCount: 25 }]);

function rm(dir, name) {
  if (!name) return;
  const full = path.join(dir, name);
  if (full.startsWith(dir + path.sep)) fs.promises.unlink(full).catch(() => {});
}

// Admin sign-ins last at most 12 hours, and end everywhere when that admin's
// password changes or the admin is removed.
const ADMIN_SESSION_MS = 12 * 60 * 60 * 1000;
function signInAdmin(req, a) {
  req.session.adminId = a.id;
  req.session.adminAt = Date.now();
  req.session.adminSv = a.sessionVersion || 0;
  req.session.csrf = crypto.randomBytes(18).toString('base64url');
}

router.use((req, res, next) => {
  let a = req.session.adminId ? db.data.admins.find(x => x.id === req.session.adminId) : null;
  if (a && (!(Date.now() - (req.session.adminAt || 0) < ADMIN_SESSION_MS) || (req.session.adminSv || 0) !== (a.sessionVersion || 0))) a = null;
  res.locals.admin = a;
  if (req.session.adminId && !a) { req.session.adminId = null; req.session.adminAt = null; }
  res.locals.section = req.path.split('/')[1] || 'dashboard';
  res.set('Cache-Control', 'no-store');
  next();
});

const csrf = (req, res, next) => req.app.locals.checkCsrf(req, res, next);

/* ---------------- auth ---------------- */

// The first admin account needs a one-time setup code, printed in the server window
// and saved to data/setup-code.txt, so a stranger cannot claim a fresh install.
let setupCode = null;
function ensureSetupCode() {
  if (db.data.admins.length) { setupCode = null; return null; }
  if (!setupCode) {
    setupCode = crypto.randomBytes(5).toString('hex').toUpperCase();
    try { fs.writeFileSync(path.join(db.DATA_DIR, 'setup-code.txt'), setupCode + '\n'); } catch (e) { /* console copy is enough */ }
    console.log(`\n  Admin setup code: ${setupCode}  (also in data/setup-code.txt)\n`);
  }
  return setupCode;
}
ensureSetupCode();

const loginByIp = security.limiter({ max: 8, windowMs: 15 * 60 * 1000 });
const loginByUser = security.limiter({ max: 20, windowMs: 15 * 60 * 1000 });

router.get('/setup', (req, res) => {
  if (db.data.admins.length) return res.redirect('/admin/login');
  ensureSetupCode();
  res.render('admin/setup', { title: 'Create admin account', errors: [] });
});

router.post('/setup', csrf, async (req, res) => {
  if (db.data.admins.length) return res.redirect('/admin/login');
  if (loginByIp.blocked(req.ip)) return res.status(429).render('admin/setup', { title: 'Create admin account', errors: ['Too many attempts. Wait 15 minutes.'] });
  const username = String(req.body.username || '').trim().slice(0, 60);
  const password = String(req.body.password || '').slice(0, 200);
  const errors = [];
  const code = String(req.body.setupCode || '').trim().toUpperCase();
  const expected = ensureSetupCode();
  if (!expected || code.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(code), Buffer.from(expected))) {
    loginByIp.hit(req.ip);
    errors.push('The setup code is wrong. It is shown in the window running the site and saved in data/setup-code.txt.');
  }
  if (username.length < 3) errors.push('Username must be at least 3 characters.');
  if (password.length < 10) errors.push('Password must be at least 10 characters.');
  if (password !== req.body.password2) errors.push('Passwords do not match.');
  if (errors.length) return res.status(400).render('admin/setup', { title: 'Create admin account', errors });
  const a = { id: db.id('adm'), username, passwordHash: await bcrypt.hash(password, 12), createdAt: new Date().toISOString() };
  db.data.admins.push(a);
  db.saveNow();
  setupCode = null;
  try { fs.unlinkSync(path.join(db.DATA_DIR, 'setup-code.txt')); } catch (e) { /* already gone */ }
  signInAdmin(req, a);
  res.redirect('/admin');
});

router.get('/login', (req, res) => {
  if (!db.data.admins.length) return res.redirect('/admin/setup');
  if (res.locals.admin) return res.redirect('/admin');
  res.render('admin/login', { title: 'Admin sign in', error: null });
});

router.post('/login', csrf, async (req, res) => {
  const user = String(req.body.username || '').trim().toLowerCase().slice(0, 60);
  if (loginByIp.blocked(req.ip) || loginByUser.blocked(user)) {
    return res.status(429).render('admin/login', { title: 'Admin sign in', error: 'Too many attempts. Wait 15 minutes.' });
  }
  const a = db.data.admins.find(x => x.username.toLowerCase() === user);
  if (!a || !(await bcrypt.compare(String(req.body.password || '').slice(0, 200), a.passwordHash))) {
    loginByIp.hit(req.ip); loginByUser.hit(user);
    return res.status(401).render('admin/login', { title: 'Admin sign in', error: 'Username or password is incorrect.' });
  }
  loginByIp.reset(req.ip);
  signInAdmin(req, a);
  res.redirect('/admin');
});

router.post('/logout', csrf, (req, res) => {
  req.session.adminId = null; req.session.adminAt = null;
  req.session.csrf = crypto.randomBytes(18).toString('base64url');
  res.redirect('/admin/login');
});

router.use((req, res, next) => {
  if (!db.data.admins.length) return res.redirect('/admin/setup');
  if (!res.locals.admin) return res.redirect('/admin/login');
  next();
});

/* ---------------- dashboard ---------------- */

function paidOrders() { return db.data.orders.filter(o => o.status === 'paid'); }

function dailySeries(days) {
  const out = [];
  const today = new Date(); today.setHours(0, 0, 0, 0);
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today); d.setDate(d.getDate() - i);
    out.push({ key: d.toISOString().slice(0, 10), date: d, revenue: 0, orders: 0 });
  }
  const idx = Object.fromEntries(out.map((o, i) => [o.key, i]));
  for (const o of paidOrders()) {
    const d = new Date(o.paidAt || o.createdAt); d.setHours(0, 0, 0, 0);
    const k = d.toISOString().slice(0, 10);
    if (k in idx) { out[idx[k]].revenue += o.total; out[idx[k]].orders++; }
  }
  return out;
}

function productStats() {
  const map = new Map();
  for (const o of paidOrders()) for (const it of o.items) {
    const s = map.get(it.productId) || { productId: it.productId, title: it.title, category: it.category, units: 0, revenue: 0 };
    s.units++; s.revenue += it.price;
    map.set(it.productId, s);
  }
  return [...map.values()].sort((a, b) => b.revenue - a.revenue);
}

function openCarts() {
  return db.data.carts.filter(c => !c.convertedOrderId && c.items.length);
}

router.get('/', (req, res) => {
  const paid = paidOrders();
  const revenue = paid.reduce((s, o) => s + o.total, 0);
  const since30 = Date.now() - 30 * 864e5;
  const revenue30 = paid.filter(o => new Date(o.paidAt || o.createdAt) >= since30).reduce((s, o) => s + o.total, 0);
  const carts = openCarts();
  res.render('admin/dashboard', {
    title: 'Dashboard',
    stats: {
      revenue, revenue30,
      orders: paid.length,
      pending: db.data.orders.filter(o => o.status === 'pending').length,
      customers: db.data.customers.length,
      products: db.data.products.length,
      activeProducts: db.data.products.filter(p => p.active).length,
      openCarts: carts.length,
      cartValue: carts.reduce((s, c) => s + store.cartTotals(c).subtotal, 0),
      aov: paid.length ? Math.round(revenue / paid.length) : 0
    },
    series: dailySeries(30),
    top: productStats().slice(0, 5),
    recent: db.data.orders.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 8)
  });
});

/* ---------------- products ---------------- */

router.get('/products', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const cat = util.CATEGORIES[req.query.category] ? req.query.category : '';
  const stats = Object.fromEntries(productStats().map(s => [s.productId, s]));
  let list = db.data.products.slice().sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999) || b.createdAt.localeCompare(a.createdAt));
  if (cat) list = list.filter(p => p.category === cat);
  if (q) list = list.filter(p => (p.title + ' ' + p.slug).toLowerCase().includes(q));
  res.render('admin/products', { title: 'Products', list, stats, q: req.query.q || '', cat });
});

function blankProduct() {
  return { id: null, title: '', slug: '', category: 'audiobook', price: 0, compareAtPrice: 0, badge: '', shortDescription: '', description: '',
    details: '', ageRange: '', cover: null, preview: null, files: [], bundleItems: [], featured: false, active: true, sortOrder: 0 };
}

router.get('/products/new', (req, res) => {
  res.render('admin/product-form', { title: 'Add product', p: blankProduct(), errors: [], all: db.data.products });
});

router.get('/products/:id', (req, res, next) => {
  const p = store.productById(req.params.id);
  if (!p) return next();
  const stats = productStats().find(s => s.productId === p.id) || { units: 0, revenue: 0 };
  res.render('admin/product-form', { title: 'Edit ' + p.title, p, errors: [], all: db.data.products, stats });
});

function cleanupUploads(req) {
  const f = req.files || {};
  (f.cover || []).forEach(x => rm(DIRS.cover, x.filename));
  (f.preview || []).forEach(x => rm(DIRS.preview, x.filename));
  (f.files || []).forEach(x => rm(DIRS.files, x.filename));
}

function withUpload(req, res, next) {
  upload(req, res, err => {
    if (err) {
      cleanupUploads(req);
      req.session.flash = { type: 'error', text: err.message || 'Upload failed.' };
      return res.redirect(req.originalUrl);
    }
    // CSRF is checked after multer has parsed the multipart body; rejected uploads are deleted.
    const t = req.body && req.body._csrf;
    if (!t || t !== req.session.csrf) cleanupUploads(req);
    req.app.locals.checkCsrf(req, res, () => next());
  });
}

function applyProductForm(p, body) {
  const errors = [];
  p.title = String(body.title || '').trim().slice(0, 150);
  if (!p.title) errors.push('Title is required.');
  p.category = util.CATEGORIES[body.category] ? body.category : 'audiobook';
  p.price = util.parseMoney(body.price);
  p.compareAtPrice = util.parseMoney(body.compareAtPrice);
  p.badge = String(body.badge || '').trim().slice(0, 20);
  p.shortDescription = String(body.shortDescription || '').trim().slice(0, 300);
  p.description = String(body.description || '').trim().slice(0, 10000);
  p.details = String(body.details || '').trim().slice(0, 200);
  p.ageRange = String(body.ageRange || '').trim().slice(0, 20);
  p.featured = body.featured === 'on';
  p.newMemberGift = body.newMemberGift === 'on';
  p.active = body.active === 'on';
  p.sortOrder = Number.parseInt(body.sortOrder, 10) || 0;
  const wantedSlug = util.slugify(body.slug || p.title);
  p.slug = store.uniqueSlug(wantedSlug, p.id);
  const ids = [].concat(body.bundleItems || []).map(String);
  p.bundleItems = p.category === 'bundle' ? ids.filter(id => id !== p.id && store.productById(id)) : [];
  return errors;
}

function applyUploads(p, req) {
  const f = req.files || {};
  if (f.cover && f.cover[0]) { rm(DIRS.cover, p.cover); p.cover = f.cover[0].filename; }
  if (f.preview && f.preview[0]) {
    rm(DIRS.preview, p.preview && p.preview.stored);
    p.preview = { stored: f.preview[0].filename, name: f.preview[0].originalname, mime: f.preview[0].mimetype, size: f.preview[0].size };
  }
  for (const x of f.files || []) {
    p.files.push({ id: db.id('fil'), name: x.originalname, stored: x.filename, mime: x.mimetype, size: x.size, uploadedAt: new Date().toISOString() });
  }
}

router.post('/products/new', withUpload, (req, res) => {
  const now = new Date().toISOString();
  const p = Object.assign(blankProduct(), { id: db.id('prd'), createdAt: now, updatedAt: now });
  const errors = applyProductForm(p, req.body);
  if (errors.length) {
    cleanupUploads(req);
    return res.status(400).render('admin/product-form', { title: 'Add product', p, errors, all: db.data.products });
  }
  applyUploads(p, req);
  db.data.products.push(p);
  db.save();
  req.flash('ok', `“${p.title}” created.`);
  res.redirect('/admin/products/' + p.id);
});

router.post('/products/:id', withUpload, (req, res, next) => {
  const p = store.productById(req.params.id);
  if (!p) { cleanupUploads(req); return next(); }
  const draft = JSON.parse(JSON.stringify(p));
  const errors = applyProductForm(draft, req.body);
  if (errors.length) {
    cleanupUploads(req);
    return res.status(400).render('admin/product-form', { title: 'Edit ' + p.title, p: draft, errors, all: db.data.products });
  }
  Object.assign(p, draft, { updatedAt: new Date().toISOString() });
  if (req.body.removeCover === 'on' && !(req.files && req.files.cover)) { rm(DIRS.cover, p.cover); p.cover = null; }
  if (req.body.removePreview === 'on' && !(req.files && req.files.preview)) { rm(DIRS.preview, p.preview && p.preview.stored); p.preview = null; }
  const removeIds = [].concat(req.body.removeFile || []);
  if (removeIds.length) {
    p.files = p.files.filter(f => {
      if (!removeIds.includes(f.id)) return true;
      rm(DIRS.files, f.stored);
      return false;
    });
  }
  // Rename files shown to customers.
  for (const f of p.files) {
    const n = req.body['fileName_' + f.id];
    if (typeof n === 'string' && n.trim()) f.name = n.trim().slice(0, 150);
  }
  applyUploads(p, req);
  db.save();
  req.flash('ok', 'Product saved.');
  res.redirect('/admin/products/' + p.id);
});

router.post('/products/:id/toggle', csrf, (req, res, next) => {
  const p = store.productById(req.params.id);
  if (!p) return next();
  p.active = !p.active;
  p.updatedAt = new Date().toISOString();
  db.save();
  req.flash('ok', `“${p.title}” is now ${p.active ? 'visible' : 'hidden'} in the shop.`);
  res.redirect(req.get('referer') && req.get('referer').includes('/admin/') ? req.get('referer') : '/admin/products');
});

router.post('/products/:id/delete', csrf, (req, res, next) => {
  const p = store.productById(req.params.id);
  if (!p) return next();
  const sold = db.data.orders.some(o => o.status === 'paid' && o.items.some(i => i.productId === p.id));
  if (sold && req.body.force !== '1') {
    req.flash('error', `“${p.title}” has been bought. Deleting it removes customers' downloads. Hide it instead, or confirm the delete on the product page.`);
    return res.redirect('/admin/products/' + p.id);
  }
  rm(DIRS.cover, p.cover);
  rm(DIRS.preview, p.preview && p.preview.stored);
  p.files.forEach(f => rm(DIRS.files, f.stored));
  db.data.products = db.data.products.filter(x => x.id !== p.id);
  for (const x of db.data.products) x.bundleItems = (x.bundleItems || []).filter(id => id !== p.id);
  for (const c of db.data.carts) c.items = c.items.filter(i => i.productId !== p.id);
  db.save();
  req.flash('ok', `“${p.title}” deleted.`);
  res.redirect('/admin/products');
});

// Admin can download any product file to check it.
router.get('/products/:id/files/:fileId', (req, res, next) => {
  const p = store.productById(req.params.id);
  const f = p && p.files.find(x => x.id === req.params.fileId);
  if (!f) return next();
  res.download(path.join(DIRS.files, f.stored), f.name);
});

/* ---------------- orders ---------------- */

router.get('/orders', (req, res) => {
  const status = ['pending', 'paid', 'refunded', 'cancelled'].includes(req.query.status) ? req.query.status : '';
  const q = String(req.query.q || '').trim().toLowerCase();
  let list = db.data.orders.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (status) list = list.filter(o => o.status === status);
  if (q) list = list.filter(o => [o.number, o.email, o.name, o.phone, ...o.items.map(i => i.title)].join(' ').toLowerCase().includes(q));
  res.render('admin/orders', { title: 'Orders', list, status, q: req.query.q || '' });
});

router.get('/orders.csv', (req, res) => {
  const rows = db.data.orders.slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(o => [
    o.number, o.createdAt, o.paidAt || '', o.status, o.name, o.email, o.phone,
    o.items.map(i => i.title).join(' | '), ((o.subtotal ?? o.total) / 100).toFixed(2), ((o.discount || 0) / 100).toFixed(2), o.discountCode || '',
    (o.total / 100).toFixed(2), o.currency, o.payment.provider || ''
  ]);
  res.attachment('orders.csv').type('text/csv').send(util.toCsv(
    ['Order', 'Created', 'Paid', 'Status', 'Name', 'Email', 'Phone', 'Items', 'Subtotal', 'Discount', 'Discount code', 'Total', 'Currency', 'Payment'], rows));
});

router.get('/orders/:id', (req, res, next) => {
  const o = store.orderById(req.params.id);
  if (!o) return next();
  res.render('admin/order', { title: 'Order ' + o.number, o, c: store.customerById(o.customerId) });
});

router.post('/orders/:id/status', csrf, async (req, res, next) => {
  const o = store.orderById(req.params.id);
  if (!o) return next();
  const s = String(req.body.status || '');
  try {
    if (s === 'paid') store.markPaid(o, { provider: o.payment.provider || 'manual' });
    else if (s === 'refunded') {
      if (req.body.stripeRefund === 'on' && o.payment.provider === 'stripe' && o.payment.paymentIntent && stripe.enabled()) {
        await stripe.refund(o.payment.paymentIntent);
      }
      o.status = 'refunded';
    } else if (s === 'cancelled' || s === 'pending') o.status = s;
    db.save();
    req.flash('ok', `Order ${o.number} marked ${o.status}.`);
  } catch (e) {
    req.flash('error', 'Stripe refund failed: ' + e.message);
  }
  res.redirect('/admin/orders/' + o.id);
});

router.post('/orders/:id/email', csrf, async (req, res, next) => {
  const o = store.orderById(req.params.id);
  if (!o) return next();
  if (o.status !== 'paid') { req.flash('error', 'Only paid orders get a confirmation email.'); return res.redirect('/admin/orders/' + o.id); }
  const r = await mailer.sendOrderConfirmation(o, { force: true });
  if (r && r.ok) req.flash('ok', mailer.configured() ? `Confirmation email sent to ${o.email}.` : `Email not set up, so it was saved to ${r.preview} instead of being sent.`);
  else req.flash('error', 'Email failed: ' + ((r && r.error) || 'unknown error'));
  res.redirect('/admin/orders/' + o.id);
});

router.post('/orders/:id/delete', csrf, (req, res, next) => {
  const o = store.orderById(req.params.id);
  if (!o) return next();
  db.data.orders = db.data.orders.filter(x => x.id !== o.id);
  db.save();
  req.flash('ok', `Order ${o.number} deleted.`);
  res.redirect('/admin/orders');
});

/* ---------------- customers ---------------- */

function customerSummary(c) {
  const orders = db.data.orders.filter(o => o.customerId === c.id);
  const paid = orders.filter(o => o.status === 'paid');
  const cart = db.data.carts.find(x => x.customerId === c.id && !x.convertedOrderId && x.items.length);
  return { c, orders: orders.length, spent: paid.reduce((s, o) => s + o.total, 0), cartItems: cart ? cart.items.length : 0, lastOrder: orders.map(o => o.createdAt).sort().pop() };
}

router.get('/customers', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  let list = db.data.customers.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (q) list = list.filter(c => [c.name, c.email, c.phone].join(' ').toLowerCase().includes(q));
  res.render('admin/customers', { title: 'Customers', list: list.map(customerSummary), q: req.query.q || '' });
});

router.get('/customers.csv', (req, res) => {
  const rows = db.data.customers.map(customerSummary).map(s => [
    s.c.name, s.c.email, s.c.phone, s.c.passwordHash ? 'yes' : 'no', s.c.marketingOptIn ? 'yes' : 'no', s.c.createdAt, s.orders, (s.spent / 100).toFixed(2)
  ]);
  res.attachment('customers.csv').type('text/csv').send(util.toCsv(['Name', 'Email', 'Phone', 'Account', 'Marketing opt-in', 'Joined', 'Orders', 'Spent'], rows));
});

router.get('/customers/:id', (req, res, next) => {
  const c = store.customerById(req.params.id);
  if (!c) return next();
  const orders = db.data.orders.filter(o => o.customerId === c.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const carts = db.data.carts.filter(x => x.customerId === c.id && !x.convertedOrderId && x.items.length);
  res.render('admin/customer', { title: c.name || c.email, s: customerSummary(c), orders, carts, store });
});

router.post('/customers/:id/delete', csrf, (req, res, next) => {
  const c = store.customerById(req.params.id);
  if (!c) return next();
  db.data.customers = db.data.customers.filter(x => x.id !== c.id);
  db.data.carts = db.data.carts.filter(x => x.customerId !== c.id);
  if (req.body.deleteOrders === 'on') {
    db.data.orders = db.data.orders.filter(o => o.customerId !== c.id);
  } else {
    // Keep sales history; orders stay readable with the name/email captured at purchase.
    for (const o of db.data.orders) if (o.customerId === c.id) o.customerId = null;
  }
  db.save();
  req.flash('ok', `Customer ${c.email} removed.`);
  res.redirect('/admin/customers');
});

/* ---------------- carts ---------------- */

const IDLE_HOURS = 1;
function cartRows() {
  return openCarts()
    .map(c => {
      const cu = store.customerById(c.customerId);
      const t = store.cartTotals(c, cu && cu.passwordHash ? cu.email : null);
      return { cart: c, customer: cu, ...t, idleH: (Date.now() - new Date(c.updatedAt)) / 36e5 };
    })
    .filter(r => r.lines.length)
    .sort((a, b) => b.cart.updatedAt.localeCompare(a.cart.updatedAt));
}
// Orders where the customer reached the payment page but never paid.
function unpaidCheckouts() {
  return db.data.orders.filter(o => o.status === 'pending').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

router.get('/carts', (req, res) => {
  const show = ['abandoned', 'known'].includes(req.query.show) ? req.query.show : 'all';
  const all = cartRows();
  let list = all;
  if (show === 'abandoned') list = all.filter(r => r.idleH > IDLE_HOURS);
  if (show === 'known') list = all.filter(r => r.customer);
  const pending = unpaidCheckouts();
  const sum = rows => rows.reduce((s, r) => s + r.total, 0);
  const stats = {
    open: all.length, openValue: sum(all),
    abandoned: all.filter(r => r.idleH > IDLE_HOURS).length, abandonedValue: sum(all.filter(r => r.idleH > IDLE_HOURS)),
    known: all.filter(r => r.customer).length,
    pending: pending.length, pendingValue: pending.reduce((s, o) => s + o.total, 0)
  };
  res.render('admin/carts', { title: 'Unfinished carts', list, pending, stats, show, idleHours: IDLE_HOURS });
});

router.get('/carts.csv', (req, res) => {
  const rows = [];
  for (const r of cartRows()) rows.push(['Cart', r.customer?.name || '', r.customer?.email || '', r.customer?.phone || '',
    r.customer ? (r.customer.marketingOptIn ? 'yes' : 'no') : '', r.lines.map(l => l.product.title).join(' | '),
    (r.total / 100).toFixed(2), r.code || '', r.cart.createdAt, r.cart.updatedAt, r.idleH.toFixed(1)]);
  for (const o of unpaidCheckouts()) {
    const c = store.customerById(o.customerId);
    rows.push(['Unpaid checkout ' + o.number, o.name, o.email, o.phone, c ? (c.marketingOptIn ? 'yes' : 'no') : '',
      o.items.map(i => i.title).join(' | '), (o.total / 100).toFixed(2), o.discountCode || '', o.createdAt, o.createdAt,
      ((Date.now() - new Date(o.createdAt)) / 36e5).toFixed(1)]);
  }
  res.attachment('unfinished-carts.csv').type('text/csv').send(util.toCsv(
    ['Type', 'Name', 'Email', 'Phone', 'Marketing opt-in', 'Items', 'Value', 'Discount code', 'Started', 'Last activity', 'Idle hours'], rows));
});

router.post('/carts/:id/delete', csrf, (req, res) => {
  db.data.carts = db.data.carts.filter(c => c.id !== req.params.id);
  db.save();
  req.flash('ok', 'Cart cleared.');
  res.redirect('/admin/carts');
});

/* ---------------- email export ---------------- */

// Every email the store knows: customer records (accounts and guest checkouts) plus
// emails typed at checkout on orders whose customer record was removed.
function emailRows() {
  const rows = new Map();
  for (const c of db.data.customers) {
    const s = customerSummary(c);
    rows.set(c.email, { email: c.email, name: c.name, phone: c.phone, account: !!c.passwordHash, optIn: !!c.marketingOptIn,
      optInAt: c.marketingOptIn ? c.marketingChangedAt : '', orders: s.orders, spent: s.spent, joined: c.createdAt, source: c.passwordHash ? 'Account' : 'Guest checkout' });
  }
  for (const o of db.data.orders) {
    if (!o.email || rows.has(o.email)) continue;
    rows.set(o.email, { email: o.email, name: o.name, phone: o.phone, account: false, optIn: false, optInAt: '', orders: 0, spent: 0, joined: o.createdAt, source: 'Order (customer removed)' });
  }
  for (const r of rows.values()) {
    const os = db.data.orders.filter(o => o.email === r.email);
    r.orders = os.length;
    r.spent = os.filter(o => o.status === 'paid').reduce((s, o) => s + o.total, 0);
  }
  return [...rows.values()].sort((a, b) => b.joined.localeCompare(a.joined));
}

router.get('/emails', (req, res) => {
  const all = emailRows();
  const subs = all.filter(r => r.optIn);
  res.render('admin/emails', { title: 'Email list', all, subs });
});

router.get('/emails.csv', (req, res) => {
  const onlySubs = req.query.subscribers === '1';
  const rows = emailRows().filter(r => !onlySubs || r.optIn).map(r => [
    r.email, r.name, r.phone, r.optIn ? 'yes' : 'no', r.optInAt || '', r.account ? 'yes' : 'no', r.source, r.orders, (r.spent / 100).toFixed(2), r.joined
  ]);
  res.attachment(onlySubs ? 'email-subscribers.csv' : 'emails.csv').type('text/csv').send(util.toCsv(
    ['Email', 'Name', 'Phone', 'Marketing opt-in', 'Opted in at', 'Account', 'Source', 'Orders', 'Spent', 'First seen'], rows));
});

/* ---------------- discount codes ---------------- */

function discountStatus(d) {
  const now = Date.now();
  if (!d.active) return ['off', 'Disabled'];
  if (d.expiresAt && new Date(d.expiresAt).getTime() < now) return ['off', 'Expired'];
  if (d.startsAt && new Date(d.startsAt).getTime() > now) return ['pending', 'Scheduled'];
  if (d.maxUses && discounts.paidUses(d).length >= d.maxUses) return ['off', 'Used up'];
  return ['on', 'Active'];
}

function discountSummary(d) {
  const uses = discounts.paidUses(d);
  return { d, uses: uses.length, revenue: uses.reduce((s, o) => s + o.total, 0), given: uses.reduce((s, o) => s + (o.discount || 0), 0), status: discountStatus(d), label: discounts.label(d) };
}

const blankDiscount = () => ({ id: null, code: '', type: 'percent', value: 10, minSubtotal: 0, maxUses: null, onePerCustomer: false,
  startsAt: null, expiresAt: null, categories: [], active: true, note: '' });

function dateOnly(iso) { return iso ? new Date(iso).toLocaleDateString('en-CA') : ''; }

function applyDiscountForm(d, body) {
  const errors = [];
  const code = discounts.normCode(body.code);
  if (!/^[A-Z0-9_-]{3,30}$/.test(code)) errors.push('Code must be 3-30 letters, numbers, - or _.');
  else if (discounts.list().some(x => x.code === code && x.id !== d.id)) errors.push(`Code ${code} already exists.`);
  d.code = code;
  d.type = body.type === 'fixed' ? 'fixed' : 'percent';
  if (d.type === 'percent') {
    d.value = Number.parseInt(body.value, 10);
    if (!(d.value >= 1 && d.value <= 100)) errors.push('Percent must be between 1 and 100.');
  } else {
    d.value = util.parseMoney(body.value);
    if (!(d.value > 0)) errors.push('Amount off must be more than 0.');
  }
  d.minSubtotal = util.parseMoney(body.minSubtotal) || 0;
  const max = Number.parseInt(body.maxUses, 10);
  d.maxUses = max > 0 ? max : null;
  d.onePerCustomer = body.onePerCustomer === 'on';
  const day = (v, end) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? new Date(v + (end ? 'T23:59:59.999' : 'T00:00:00')).toISOString() : null;
  d.startsAt = day(body.startsAt, false);
  d.expiresAt = day(body.expiresAt, true);
  if (d.startsAt && d.expiresAt && d.startsAt > d.expiresAt) errors.push('The end date is before the start date.');
  d.categories = [].concat(body.categories || []).map(String).filter(c => util.CATEGORIES[c]);
  d.active = body.active === 'on';
  d.note = String(body.note || '').trim().slice(0, 200);
  return errors;
}

router.get('/discounts', (req, res) => {
  const list = discounts.list().slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(discountSummary);
  res.render('admin/discounts', { title: 'Discount codes', list });
});

router.get('/discounts/new', (req, res) => {
  res.render('admin/discount-form', { title: 'New discount code', d: blankDiscount(), errors: [], dateOnly });
});

router.get('/discounts/:id', (req, res, next) => {
  const d = discounts.byId(req.params.id);
  if (!d) return next();
  const orders = discounts.paidUses(d).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.render('admin/discount-form', { title: 'Edit ' + d.code, d, errors: [], dateOnly, summary: discountSummary(d), orders });
});

router.post('/discounts/new', csrf, (req, res) => {
  const d = blankDiscount();
  const errors = applyDiscountForm(d, req.body);
  if (errors.length) return res.status(400).render('admin/discount-form', { title: 'New discount code', d, errors, dateOnly });
  d.id = db.id('dsc');
  d.createdAt = d.updatedAt = new Date().toISOString();
  discounts.list().push(d);
  db.save();
  req.flash('ok', `Discount code ${d.code} created.`);
  res.redirect('/admin/discounts');
});

router.post('/discounts/:id', csrf, (req, res, next) => {
  const d = discounts.byId(req.params.id);
  if (!d) return next();
  const copy = { ...d };
  const errors = applyDiscountForm(copy, req.body);
  if (errors.length) return res.status(400).render('admin/discount-form', { title: 'Edit ' + d.code, d: copy, errors, dateOnly, summary: discountSummary(d), orders: [] });
  // Carts holding the old code keep working after a rename.
  if (copy.code !== d.code) for (const c of db.data.carts) if (c.discountCode === d.code) c.discountCode = copy.code;
  Object.assign(d, copy, { updatedAt: new Date().toISOString() });
  db.save();
  req.flash('ok', `Discount code ${d.code} saved.`);
  res.redirect('/admin/discounts');
});

router.post('/discounts/:id/toggle', csrf, (req, res, next) => {
  const d = discounts.byId(req.params.id);
  if (!d) return next();
  d.active = !d.active;
  d.updatedAt = new Date().toISOString();
  db.save();
  req.flash('ok', `${d.code} is now ${d.active ? 'enabled' : 'disabled'}.`);
  res.redirect('/admin/discounts');
});

router.post('/discounts/:id/delete', csrf, (req, res, next) => {
  const d = discounts.byId(req.params.id);
  if (!d) return next();
  db.data.discounts = discounts.list().filter(x => x.id !== d.id);
  for (const c of db.data.carts) if (c.discountCode === d.code) c.discountCode = null;
  db.save();
  req.flash('ok', `Discount code ${d.code} deleted. Past orders keep the code in their history.`);
  res.redirect('/admin/discounts');
});

/* ---------------- sales ---------------- */

router.get('/sales', (req, res) => {
  const days = [7, 30, 90, 365].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const series = dailySeries(days);
  const byCategory = {};
  for (const s of productStats()) {
    const k = s.category || 'other';
    byCategory[k] = byCategory[k] || { units: 0, revenue: 0 };
    byCategory[k].units += s.units; byCategory[k].revenue += s.revenue;
  }
  const paid = paidOrders();
  res.render('admin/sales', {
    title: 'Sales', days, series, products: productStats(), byCategory,
    totals: {
      revenue: paid.reduce((s, o) => s + o.total, 0),
      period: series.reduce((s, d) => s + d.revenue, 0),
      periodOrders: series.reduce((s, d) => s + d.orders, 0),
      refunded: db.data.orders.filter(o => o.status === 'refunded').reduce((s, o) => s + o.total, 0),
      discounts: paid.reduce((s, o) => s + (o.discount || 0), 0)
    }
  });
});

/* ---------------- settings ---------------- */

/* ---------------- announcement banner ---------------- */

const ANN_COLORS = ['yellow', 'green', 'red', 'blue', 'cream'];

router.get('/announcement', (req, res) => {
  res.render('admin/announcement', { title: 'Announcement banner', a: store.settings().announcement, colors: ANN_COLORS, errors: [] });
});

router.post('/announcement', csrf, (req, res) => {
  const a = store.settings().announcement;
  const next = {
    enabled: req.body.enabled === 'on',
    text: String(req.body.text || '').trim().slice(0, 200),
    linkText: String(req.body.linkText || '').trim().slice(0, 40),
    linkUrl: String(req.body.linkUrl || '').trim().slice(0, 300),
    color: ANN_COLORS.includes(req.body.color) ? req.body.color : 'yellow',
    dismissible: req.body.dismissible === 'on'
  };
  const errors = [];
  if (next.enabled && !next.text) errors.push('Write the banner text, or untick “Show the banner”.');
  if (next.linkUrl && !security.isLocalPath(next.linkUrl) && !/^https:\/\/[^\s\\]+$/.test(next.linkUrl)) errors.push('The link must start with / (a page on this site) or https://.');
  if (next.linkText && !next.linkUrl) errors.push('Add a link address for the link text, or clear the link text.');
  if (errors.length) return res.status(400).render('admin/announcement', { title: 'Announcement banner', a: { ...a, ...next }, colors: ANN_COLORS, errors });
  const changed = ['text', 'linkText', 'linkUrl'].some(k => a[k] !== next[k]) || (!a.enabled && next.enabled);
  Object.assign(a, next);
  // A new version shows again to visitors who closed the previous one.
  if (changed) a.updatedAt = new Date().toISOString();
  db.save();
  req.flash('ok', next.enabled ? 'Announcement saved and live.' : 'Announcement saved. The banner is hidden.');
  res.redirect('/admin/announcement');
});

router.post('/announcement/remove', csrf, (req, res) => {
  store.settings().announcement.enabled = false;
  db.save();
  req.flash('ok', 'Banner removed from the site. Your text is kept for next time.');
  res.redirect('/admin/announcement');
});

router.get('/settings', (req, res) => {
  res.render('admin/settings', {
    title: 'Settings', shopSettings: store.settings(), admins: db.data.admins, webhook: !!process.env.STRIPE_WEBHOOK_SECRET, live: (process.env.STRIPE_SECRET_KEY || '').startsWith('sk_live'),
    conn: { ip: req.ip, forwarded: String(req.get('x-forwarded-for') || ''), trustProxy: req.app.get('trust proxy') },
    mail: { configured: mailer.configured(), from: mailer.from(), siteUrl: mailer.siteUrl(), host: process.env.SMTP_HOST || '' },
    backups: { status: backup.status(), remote: backup.remoteConfigured(), local: backup.localSnapshots(), keepDays: backup.keepDays(), hour: backup.backupHour(), bucket: process.env.BACKUP_S3_BUCKET || '' }
  });
});

router.post('/settings/test-email', csrf, async (req, res) => {
  const to = util.normEmail(req.body.to);
  if (!util.validEmail(to)) { req.flash('error', 'Enter a valid email address.'); return res.redirect('/admin/settings#email'); }
  try {
    const r = await mailer.sendTest(to);
    req.flash('ok', mailer.configured() ? `Test email sent to ${to}.` : `Email not set up, so the test was saved to ${r.preview} instead of being sent.`);
  } catch (e) {
    req.flash('error', 'Test email failed: ' + e.message);
  }
  res.redirect('/admin/settings#email');
});

router.post('/backups/run', csrf, async (req, res) => {
  try {
    const s = await backup.run('manual');
    req.flash('ok', `Backup saved${s.last && s.last.remote ? ' locally and off-site' : ' locally (off-site storage is not set up)'}.`);
  } catch (e) {
    req.flash('error', 'Backup failed: ' + e.message);
  }
  res.redirect('/admin/settings#backups');
});

router.get('/backups/:date', (req, res, next) => {
  const f = backup.localSnapshotPath(req.params.date);
  if (!f) return next();
  res.set('Cache-Control', 'private, no-store');
  res.download(f, `littleleafbloom-backup-${req.params.date}.json.gz`);
});

router.post('/settings/shop', csrf, (req, res) => {
  const wanted = [].concat(req.body.comingSoon || []).map(String).filter(c => util.CATEGORIES[c]);
  store.settings().comingSoon = [...new Set(wanted)];
  db.save();
  req.flash('ok', 'Shop settings saved.');
  res.redirect('/admin/settings');
});

router.post('/settings/password', csrf, async (req, res) => {
  const a = res.locals.admin;
  if (!(await bcrypt.compare(String(req.body.current || '').slice(0, 200), a.passwordHash))) req.flash('error', 'Current password is incorrect.');
  else if (String(req.body.password || '').length < 10) req.flash('error', 'New password must be at least 10 characters.');
  else if (req.body.password !== req.body.password2) req.flash('error', 'New passwords do not match.');
  else if (String(req.body.password).length > 200) req.flash('error', 'New password is too long (200 characters max).');
  else {
    a.passwordHash = await bcrypt.hash(req.body.password, 12);
    // Signs this admin out on every other device.
    a.sessionVersion = (a.sessionVersion || 0) + 1;
    req.session.adminSv = a.sessionVersion;
    db.save();
    req.flash('ok', 'Password changed. Other devices signed in as you were signed out.');
  }
  res.redirect('/admin/settings');
});

router.post('/settings/admins', csrf, async (req, res) => {
  const username = String(req.body.username || '').trim().slice(0, 60);
  const password = String(req.body.password || '');
  if (username.length < 3 || password.length < 10 || password.length > 200) req.flash('error', 'Username needs 3+ characters and password 10-200 characters.');
  else if (db.data.admins.some(a => a.username.toLowerCase() === username.toLowerCase())) req.flash('error', 'That username exists.');
  else {
    db.data.admins.push({ id: db.id('adm'), username, passwordHash: await bcrypt.hash(password, 12), createdAt: new Date().toISOString() });
    db.save();
    req.flash('ok', `Admin ${username} added.`);
  }
  res.redirect('/admin/settings');
});

router.post('/settings/admins/:id/delete', csrf, (req, res) => {
  if (req.params.id === res.locals.admin.id) req.flash('error', 'You cannot remove yourself.');
  else { db.data.admins = db.data.admins.filter(a => a.id !== req.params.id); db.save(); req.flash('ok', 'Admin removed.'); }
  res.redirect('/admin/settings');
});

router.use((req, res) => res.status(404).render('admin/message', { title: 'Not found', message: 'That admin page does not exist.' }));

module.exports = router;
