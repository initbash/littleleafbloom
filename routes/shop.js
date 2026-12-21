'use strict';
const express = require('express');
const store = require('../lib/store');
const util = require('../lib/util');
const stripe = require('../lib/stripe');
const db = require('../lib/db');
const discounts = require('../lib/discounts');
const security = require('../lib/security');

// Wrong discount codes per visitor (stops guessing codes) and order attempts per IP.
const codeTries = security.limiter({ max: 10, windowMs: 15 * 60 * 1000 });
const checkoutTries = security.limiter({ max: 30, windowMs: 15 * 60 * 1000 });

const router = express.Router();

function siteUrl(req) {
  return (process.env.SITE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
}

function sorted(list) {
  return list.slice().sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999) || b.createdAt.localeCompare(a.createdAt));
}

router.get('/', (req, res) => {
  const all = sorted(store.activeProducts());
  let favorites = all.filter(p => p.featured);
  if (favorites.length < 4) favorites = favorites.concat(all.filter(p => !p.featured)).slice(0, 4);
  res.render('home', { title: 'Little Leaf Bloom · Audiobooks, eBooks & Coloring Books for Kids', favorites: favorites.slice(0, 8) });
});

router.get('/shop', (req, res) => {
  const category = util.CATEGORIES[req.query.category] ? req.query.category : '';
  const q = String(req.query.q || '').trim().slice(0, 100);
  const sort = ['new', 'price-asc', 'price-desc', 'name'].includes(req.query.sort) ? req.query.sort : '';
  const free = req.query.free === '1';
  let list = sorted(store.activeProducts());
  if (category) list = list.filter(p => p.category === category);
  if (free) list = list.filter(p => p.price === 0);
  if (q) {
    const needle = q.toLowerCase();
    list = list.filter(p => [p.title, p.shortDescription, p.description, util.CATEGORIES[p.category].label]
      .join(' ').toLowerCase().includes(needle));
  }
  if (sort === 'new') list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (sort === 'price-asc') list.sort((a, b) => a.price - b.price);
  if (sort === 'price-desc') list.sort((a, b) => b.price - a.price);
  if (sort === 'name') list.sort((a, b) => a.title.localeCompare(b.title));
  const heading = free ? 'Free Activities' : category ? util.CATEGORIES[category].plural : q ? `Search: “${q}”` : 'Shop All Books';
  res.render('shop', { title: heading + ' · Little Leaf Bloom', products: list, category, q, sort, free, heading });
});

router.get('/bundles', (req, res) => res.redirect('/shop?category=bundle'));

router.get('/product/:slug', (req, res, next) => {
  const p = store.productBySlug(req.params.slug);
  if (!p || !p.active) return next();
  const included = (p.bundleItems || []).map(store.productById).filter(Boolean);
  const related = store.activeProducts().filter(x => x.id !== p.id && x.category === p.category).slice(0, 4);
  const inCart = store.cartLines(store.getCart(req, false)).some(l => l.product.id === p.id);
  const owned = store.ownsProduct(req.session.cid, p.id);
  res.render('product', { title: p.title + ' · Little Leaf Bloom', p, included, related, inCart, owned });
});

/* ---------------- cart ---------------- */

router.get('/cart', (req, res) => {
  const t = store.cartTotals(store.getCart(req, false), res.locals.customer?.email);
  res.render('cart', { title: 'Your Cart · Little Leaf Bloom', ...t, cancelled: req.query.cancelled === '1' });
});

router.post('/cart/add', (req, res) => {
  const pid = String(req.body.productId || '');
  const soon = store.isComingSoon(store.productById(pid));
  const ok = store.addToCart(req, pid);
  const count = store.cartLines(store.getCart(req, false)).length;
  const msg = soon ? 'That title is coming soon and cannot be bought yet.' : 'That product is no longer available.';
  if (req.xhr || (req.get('accept') || '').includes('application/json')) {
    return res.status(ok ? 200 : soon ? 409 : 404).json(ok ? { ok, count } : { ok, count, error: msg });
  }
  if (!ok) req.flash('error', msg);
  if (req.body.buyNow === '1') return res.redirect('/checkout');
  res.redirect(security.localPath(req.body.back, '/cart'));
});

router.post('/cart/discount', (req, res) => {
  const code = discounts.normCode(req.body.code).slice(0, 40);
  const cart = store.getCart(req, false);
  const back = req.body.back === '/checkout' ? '/checkout' : '/cart';
  if (!res.locals.customer) {
    req.flash('error', 'Sign in or create an account to use a discount code.');
    return res.redirect('/account?next=' + encodeURIComponent(back));
  }
  if (!cart || !store.cartLines(cart).length) return res.redirect('/cart');
  if (!code) { cart.discountCode = null; db.save(); return res.redirect('/cart'); }
  const who = req.ip + ':' + res.locals.customer.id;
  if (codeTries.blocked(who)) {
    req.flash('error', 'Too many wrong codes. Wait 15 minutes and try again.');
    return res.redirect(back);
  }
  const d = discounts.byCode(code);
  const r = discounts.apply(d, store.cartLines(cart), res.locals.customer?.email);
  if (r.error) {
    if (!d) codeTries.hit(who);
    req.flash('error', r.error);
  } else {
    cart.discountCode = d.code;
    cart.updatedAt = new Date().toISOString();
    db.save();
    req.flash('ok', `Code ${d.code} applied: ${discounts.label(d)}.`);
  }
  res.redirect(req.body.back === '/checkout' ? '/checkout' : '/cart');
});

router.post('/cart/discount/remove', (req, res) => {
  const cart = store.getCart(req, false);
  if (cart) { cart.discountCode = null; db.save(); }
  res.redirect(req.body.back === '/checkout' ? '/checkout' : '/cart');
});

router.post('/cart/remove', (req, res) => {
  store.removeFromCart(req, String(req.body.productId || ''));
  res.redirect('/cart');
});

/* ---------------- checkout ---------------- */

router.get('/checkout', (req, res) => {
  const t = store.cartTotals(store.getCart(req, false), res.locals.customer?.email);
  if (!t.count) return res.redirect('/cart');
  const c = res.locals.customer;
  res.render('checkout', { title: 'Checkout · Little Leaf Bloom', ...t, form: { name: c?.name || '', email: c?.email || '', phone: c?.phone || '' }, errors: [] });
});

router.post('/checkout', async (req, res, next) => {
  try {
    const cart = store.getCart(req, false);
    if (!store.cartLines(cart).length) return res.redirect('/cart');
    if (checkoutTries.blocked(req.ip)) {
      req.flash('error', 'Too many checkout attempts. Wait a few minutes and try again.');
      return res.redirect('/cart');
    }
    checkoutTries.hit(req.ip);
    const form = {
      name: String(req.body.name || '').trim().slice(0, 100),
      email: util.normEmail(req.body.email).slice(0, 200),
      phone: String(req.body.phone || '').trim().slice(0, 30),
      marketing: req.body.marketing === 'on'
    };
    if (res.locals.customer) form.email = res.locals.customer.email;
    const t = store.cartTotals(cart, res.locals.customer ? res.locals.customer.email : null);
    const errors = [];
    if (t.codeError) errors.push(`Discount code ${t.code}: ${t.codeError} Remove it to continue.`);
    if (!form.name) errors.push('Enter your name.');
    if (!util.validEmail(form.email)) errors.push('Enter a valid email address.');
    if (!util.validPhone(form.phone)) errors.push('Enter a valid phone number.');
    if (req.body.agree !== 'on') errors.push('Accept the terms to continue.');
    if (t.total > 0 && !stripe.enabled() && !stripe.testCheckoutAllowed()) {
      // Never give products away on a public site just because the Stripe key is missing.
      console.error('Checkout refused: STRIPE_SECRET_KEY is not set on a public site (SITE_URL is https).');
      errors.push('Checkout is unavailable right now. Please try again later.');
    }
    if (errors.length) return res.status(400).render('checkout', { title: 'Checkout · Little Leaf Bloom', ...t, form, errors });

    let customer = res.locals.customer;
    if (customer) {
      customer.name = form.name;
      customer.phone = form.phone;
      customer.lastSeen = new Date().toISOString();
      if (form.marketing) store.setMarketing(customer, true, 'checkout');
      db.save();
    } else {
      customer = store.upsertCustomer(form);
      // Only the account owner can change a registered account's email preferences.
      if (form.marketing && !customer.passwordHash) store.setMarketing(customer, true, 'checkout');
    }
    // Link the cart to the customer so the admin can see who owns it.
    cart.customerId = customer.id;
    db.save();
    const order = store.createOrder({ customer, lines: t.lines, cartId: cart.id, linked: !!req.session.cid, discountCode: t.code, perLine: t.perLine });

    if (order.total === 0 || !stripe.enabled()) {
      store.markPaid(order, { provider: order.total === 0 ? 'free' : 'test' });
      req.session.lastOrder = order.accessToken;
      return res.redirect('/order/' + order.accessToken);
    }

    const base = siteUrl(req);
    const session = await stripe.createCheckoutSession(order, base, pid => {
      const p = store.productById(pid);
      return p && p.cover && /^https:/.test(base) ? `${base}/uploads/covers/${p.cover}` : null;
    });
    order.payment.provider = 'stripe';
    order.payment.sessionId = session.id;
    db.save();
    res.redirect(303, session.url);
  } catch (err) { next(err); }
});

router.get('/checkout/success', async (req, res, next) => {
  try {
    const order = store.orderById(String(req.query.order || ''));
    if (!order || !order.payment.sessionId || req.query.session_id !== order.payment.sessionId) return res.redirect('/');
    if (order.status !== 'paid' && stripe.enabled()) {
      const s = await stripe.retrieveSession(order.payment.sessionId);
      if (store.stripePaysOrder(order, s)) store.markPaid(order, { paymentIntent: s.payment_intent || null });
      else if (s.payment_status === 'paid') console.error(`Stripe session ${s.id} does not match order ${order.number}; not marked paid.`);
    }
    req.session.lastOrder = order.accessToken;
    res.redirect('/order/' + order.accessToken);
  } catch (err) { next(err); }
});

module.exports = router;
