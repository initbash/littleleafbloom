'use strict';
// Discount codes. A code is validated every time the cart is priced, so a code that
// expires or runs out while sitting in a cart simply stops applying.
const db = require('./db');
const { normEmail, money } = require('./util');

function list() {
  if (!Array.isArray(db.data.discounts)) db.data.discounts = [];
  return db.data.discounts;
}

function normCode(code) { return String(code || '').trim().toUpperCase().replace(/\s+/g, ''); }
function byId(id) { return list().find(d => d.id === id); }
function byCode(code) { const c = normCode(code); return c ? list().find(d => d.code === c) : null; }

// Paid orders that used this code (refunded orders free their use again).
function paidUses(d) { return db.data.orders.filter(o => o.status === 'paid' && o.discountCode === d.code); }

function usedByEmail(d, email) {
  const e = normEmail(email);
  return !!e && paidUses(d).some(o => o.email === e);
}

// Why a code cannot be used right now, or null when it can. `email` is optional
// (only known at checkout) and enables the one-use-per-customer check.
function problem(d, subtotalEligible, email) {
  if (!d || !d.active) return 'That code is not valid.';
  const now = Date.now();
  if (d.startsAt && new Date(d.startsAt).getTime() > now) return 'That code is not active yet.';
  if (d.expiresAt && new Date(d.expiresAt).getTime() < now) return 'That code has expired.';
  if (d.maxUses && paidUses(d).length >= d.maxUses) return 'That code has been fully used.';
  if (subtotalEligible <= 0) return 'That code does not apply to the items in your cart.';
  if (d.minSubtotal && subtotalEligible < d.minSubtotal) return `That code needs at least ${money(d.minSubtotal)} of eligible items.`;
  if (d.onePerCustomer && email && usedByEmail(d, email)) return 'You have already used that code.';
  return null;
}

function eligible(d, product) {
  return !d.categories || !d.categories.length || d.categories.includes(product.category);
}

// Prices cart lines with a code. Returns { discount, perLine: Map(productId -> cents off), error }.
// The discount is spread across eligible lines in proportion to their price, so each
// order line records what was actually paid for it.
function apply(d, lines, email) {
  if (!d) return { discount: 0, perLine: new Map(), error: 'That code is not valid.' };
  const elig = lines.filter(l => eligible(d, l.product) && l.product.price > 0);
  const base = elig.reduce((s, l) => s + l.product.price, 0);
  const err = problem(d, base, email);
  if (err) return { discount: 0, perLine: new Map(), error: err };
  let discount = d.type === 'percent' ? Math.round(base * Math.min(d.value, 100) / 100) : Math.min(d.value, base);
  const perLine = new Map();
  let left = discount;
  elig.forEach((l, i) => {
    const off = i === elig.length - 1 ? left : Math.min(left, Math.round(discount * l.product.price / base));
    perLine.set(l.product.id, off);
    left -= off;
  });
  return { discount, perLine, error: null };
}

function label(d) {
  return d.type === 'percent' ? `${d.value}% off` : `${money(d.value)} off`;
}

module.exports = { list, normCode, byId, byCode, paidUses, problem, apply, label, eligible };
