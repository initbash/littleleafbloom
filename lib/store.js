'use strict';
const db = require('./db');
const { slugify, normEmail } = require('./util');
const discounts = require('./discounts');

/* ---------------- products ---------------- */

function products() { return db.data.products; }
function activeProducts() { return products().filter(p => p.active); }
function productById(id) { return products().find(p => p.id === id); }
function productBySlug(slug) { return products().find(p => p.slug === slug); }

function uniqueSlug(title, exceptId) {
  const base = slugify(title);
  let slug = base, n = 2;
  while (products().some(p => p.slug === slug && p.id !== exceptId)) slug = base + '-' + n++;
  return slug;
}

/* ---------------- shop settings ---------------- */

// Categories listed in settings.comingSoon are shown but cannot be bought or downloaded yet.
function settings() {
  if (!db.data.settings) db.data.settings = { comingSoon: ['audiobook', 'ebook'] };
  if (!Array.isArray(db.data.settings.comingSoon)) db.data.settings.comingSoon = [];
  if (!db.data.settings.announcement) {
    db.data.settings.announcement = {
      enabled: true, text: 'New here? Create a free account and get the Starter Pack free!',
      linkText: 'Sign up', linkUrl: '/account?mode=register', color: 'yellow', dismissible: true,
      updatedAt: new Date().toISOString()
    };
  }
  return db.data.settings;
}
function categoryComingSoon(category) { return settings().comingSoon.includes(category); }
function isComingSoon(p) { return !!p && categoryComingSoon(p.category); }

/* ---------------- customers ---------------- */

function customerById(id) { return db.data.customers.find(c => c.id === id); }
function customerByEmail(email) {
  const e = normEmail(email);
  return db.data.customers.find(c => c.email === e);
}

function upsertCustomer({ name, email, phone }) {
  const e = normEmail(email);
  let c = customerByEmail(e);
  const now = new Date().toISOString();
  if (!c) {
    c = { id: db.id('cus'), name: name || '', email: e, phone: phone || '', passwordHash: null, createdAt: now, lastSeen: now };
    db.data.customers.push(c);
  } else if (!c.passwordHash) {
    // A guest checkout must not rewrite the details of a registered account.
    if (name) c.name = name;
    if (phone) c.phone = phone;
    c.lastSeen = now;
  }
  db.save();
  return c;
}

// Marketing email consent. Only opting in is recorded from forms; opting out happens
// from the account page or by the admin.
function setMarketing(c, on, source) {
  if (!!c.marketingOptIn === !!on) return;
  c.marketingOptIn = !!on;
  c.marketingChangedAt = new Date().toISOString();
  c.marketingSource = source || null;
  db.save();
}

/* ---------------- carts ---------------- */

function cartById(id) { return id ? db.data.carts.find(c => c.id === id) : null; }

// Returns the cart for this browser session, creating it lazily when `create` is set.
function getCart(req, create) {
  let cart = cartById(req.session.cartId);
  if (!cart && req.session.cid) {
    cart = db.data.carts.find(c => c.customerId === req.session.cid && !c.convertedOrderId);
    if (cart) req.session.cartId = cart.id;
  }
  if (cart && cart.convertedOrderId) cart = null;
  if (!cart && create) {
    const now = new Date().toISOString();
    cart = { id: db.id('cart'), customerId: req.session.cid || null, items: [], createdAt: now, updatedAt: now, convertedOrderId: null };
    db.data.carts.push(cart);
    req.session.cartId = cart.id;
    db.save();
  }
  if (cart && req.session.cid && !cart.customerId) { cart.customerId = req.session.cid; db.save(); }
  return cart;
}

function cartLines(cart) {
  if (!cart) return [];
  return cart.items
    .map(i => ({ ...i, product: productById(i.productId) }))
    .filter(l => l.product && l.product.active && !isComingSoon(l.product));
}

// Discount codes only apply for signed-in customers: pass the account email, or nothing for guests.
function cartTotals(cart, email) {
  const lines = cartLines(cart);
  const subtotal = lines.reduce((s, l) => s + l.product.price, 0);
  const out = { lines, subtotal, discount: 0, code: null, codeLabel: '', codeError: null, perLine: new Map(), total: subtotal, count: lines.length };
  if (cart && cart.discountCode && lines.length) {
    const d = discounts.byCode(cart.discountCode);
    const r = email ? discounts.apply(d, lines, email) : { error: 'Sign in to use a discount code.' };
    out.code = d ? d.code : cart.discountCode;
    out.codeLabel = d ? discounts.label(d) : '';
    if (r.error) out.codeError = r.error;
    else { out.discount = r.discount; out.perLine = r.perLine; out.total = subtotal - r.discount; }
  }
  return out;
}

function addToCart(req, productId) {
  const p = productById(productId);
  if (!p || !p.active || isComingSoon(p)) return false;
  const cart = getCart(req, true);
  if (!cart.items.some(i => i.productId === productId)) {
    cart.items.push({ productId, addedAt: new Date().toISOString() });
  }
  cart.updatedAt = new Date().toISOString();
  db.save();
  return true;
}

function removeFromCart(req, productId) {
  const cart = getCart(req, false);
  if (!cart) return;
  cart.items = cart.items.filter(i => i.productId !== productId);
  cart.updatedAt = new Date().toISOString();
  db.save();
}

/* ---------------- orders ---------------- */

function orderById(id) { return db.data.orders.find(o => o.id === id); }
function orderByToken(t) { return t ? db.data.orders.find(o => o.accessToken === t) : null; }
// Orders shown in a customer's library: placed while signed in, or claimed with
// the order's private link. Guest orders are not exposed just by knowing an email.
function ordersForCustomer(cid) {
  return db.data.orders.filter(o => o.customerId === cid && o.linkedToAccount).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function createOrder({ customer, lines, cartId, linked, discountCode, perLine }) {
  const now = new Date().toISOString();
  db.data.meta.orderSeq = (db.data.meta.orderSeq || 1000) + 1;
  const items = lines.map(l => {
    const listPrice = l.price !== undefined ? l.price : l.product.price;
    const off = (perLine && perLine.get(l.product.id)) || 0;
    return { productId: l.product.id, title: l.product.title, category: l.product.category, listPrice, price: listPrice - off };
  });
  const subtotal = items.reduce((s, i) => s + i.listPrice, 0);
  const total = items.reduce((s, i) => s + i.price, 0);
  const order = {
    id: db.id('ord'),
    number: 'LLB-' + db.data.meta.orderSeq,
    customerId: customer.id,
    name: customer.name,
    email: customer.email,
    phone: customer.phone,
    items,
    subtotal,
    discount: subtotal - total,
    discountCode: subtotal > total ? discountCode : null,
    total,
    currency: (process.env.CURRENCY || 'usd').toLowerCase(),
    status: 'pending',
    payment: { provider: null, sessionId: null, paymentIntent: null },
    accessToken: db.token(),
    cartId: cartId || null,
    linkedToAccount: !!linked,
    downloads: 0,
    createdAt: now,
    paidAt: null
  };
  db.data.orders.push(order);
  db.save();
  return order;
}

// A Stripe Checkout Session really pays this order: same session, order id, amount and currency.
function stripePaysOrder(order, s) {
  return !!s && s.payment_status === 'paid' && s.id === order.payment.sessionId &&
    (s.metadata || {}).order_id === order.id && s.amount_total === order.total &&
    String(s.currency || '').toLowerCase() === order.currency;
}

// Functions called (after the current request) whenever an order becomes paid.
const paidHooks = [];
function onPaid(fn) { paidHooks.push(fn); }

function markPaid(order, extra) {
  if (order.status === 'paid') return order;
  order.status = 'paid';
  order.paidAt = new Date().toISOString();
  Object.assign(order.payment, extra || {});
  const cart = cartById(order.cartId);
  if (cart) { cart.convertedOrderId = order.id; cart.items = []; cart.updatedAt = order.paidAt; }
  db.save();
  for (const fn of paidHooks) setImmediate(() => Promise.resolve().then(() => fn(order)).catch(e => console.error('After-payment task failed:', e.message)));
  return order;
}

// Products a paid order grants: each bought item plus bundle contents.
function entitledProductIds(order) {
  if (!order || order.status !== 'paid') return [];
  const ids = new Set();
  for (const it of order.items) {
    ids.add(it.productId);
    const p = productById(it.productId);
    if (p && p.category === 'bundle') (p.bundleItems || []).forEach(b => ids.add(b));
  }
  return [...ids];
}

// Products every new account receives for free (flag set per product in the admin).
function giftProducts() { return activeProducts().filter(p => p.newMemberGift && !isComingSoon(p)); }

// Called once when an account is created. Each gift becomes a $0 paid order in the
// customer's library; a product they already own or were already given is skipped.
function grantNewMemberGifts(customer) {
  customer.giftsGranted = customer.giftsGranted || [];
  const owned = new Set(ordersForCustomer(customer.id).flatMap(entitledProductIds));
  const granted = [];
  for (const p of giftProducts()) {
    if (customer.giftsGranted.includes(p.id) || owned.has(p.id)) continue;
    const order = createOrder({ customer, lines: [{ product: p, price: 0 }], linked: true });
    order.gift = true;
    markPaid(order, { provider: 'gift' });
    customer.giftsGranted.push(p.id);
    granted.push(p);
  }
  db.save();
  return granted;
}

function ownsProduct(customerId, productId) {
  return !!customerId && ordersForCustomer(customerId).some(o => entitledProductIds(o).includes(productId));
}

function libraryForOrders(orders) {
  const seen = new Map();
  for (const o of orders) {
    for (const pid of entitledProductIds(o)) {
      if (seen.has(pid)) continue;
      const p = productById(pid);
      if (p) seen.set(pid, { product: p, order: o });
    }
  }
  return [...seen.values()];
}

module.exports = {
  products, activeProducts, productById, productBySlug, uniqueSlug,
  settings, categoryComingSoon, isComingSoon, giftProducts, grantNewMemberGifts, ownsProduct,
  customerById, customerByEmail, upsertCustomer, setMarketing,
  cartById, getCart, cartLines, cartTotals, addToCart, removeFromCart,
  orderById, orderByToken, ordersForCustomer, createOrder, markPaid, onPaid, stripePaysOrder,
  entitledProductIds, libraryForOrders
};
