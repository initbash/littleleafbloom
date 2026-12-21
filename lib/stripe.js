'use strict';
// Stripe Checkout over the REST API (no SDK needed).
const crypto = require('crypto');

const API = 'https://api.stripe.com/v1';

function enabled() { return !!process.env.STRIPE_SECRET_KEY; }
// Test mode (orders complete without payment) only runs locally, unless explicitly allowed.
function testCheckoutAllowed() {
  return process.env.ALLOW_TEST_CHECKOUT === 'true' || !/^https:/i.test(process.env.SITE_URL || '');
}

function encode(obj, prefix, out) {
  out = out || [];
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') encode(v, key, out);
    else out.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(v)));
  }
  return out.join('&');
}

async function call(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + process.env.STRIPE_SECRET_KEY,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: body ? encode(body) : undefined
  });
  const json = await res.json();
  if (!res.ok) {
    const err = new Error((json.error && json.error.message) || 'Stripe request failed');
    err.stripe = json.error;
    throw err;
  }
  return json;
}

async function createCheckoutSession(order, siteUrl, imageUrlFor) {
  // Lines that cost nothing after a discount are left out (Stripe needs a positive total).
  const line_items = {};
  order.items.filter(it => it.price > 0).forEach((it, i) => {
    const img = imageUrlFor(it.productId);
    line_items[i] = {
      quantity: 1,
      price_data: {
        currency: order.currency,
        unit_amount: it.price,
        product_data: { name: it.title + (it.listPrice > it.price ? ` (code ${order.discountCode})` : ''), ...(img ? { images: { 0: img } } : {}) }
      }
    };
  });
  return call('POST', '/checkout/sessions', {
    mode: 'payment',
    customer_email: order.email,
    client_reference_id: order.id,
    metadata: { order_id: order.id, order_number: order.number },
    payment_intent_data: { metadata: { order_id: order.id, order_number: order.number } },
    line_items,
    // Charge in the shop's own currency (CURRENCY, default usd). Without this Stripe's
    // Adaptive Pricing shows prices converted to the visitor's local currency.
    adaptive_pricing: { enabled: false },
    success_url: `${siteUrl}/checkout/success?order=${order.id}&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${siteUrl}/cart?cancelled=1`
  });
}

function retrieveSession(id) { return call('GET', '/checkout/sessions/' + encodeURIComponent(id)); }

function refund(paymentIntent) { return call('POST', '/refunds', { payment_intent: paymentIntent }); }

// Verifies the Stripe-Signature header (v1 scheme, 5 minute tolerance).
function verifyWebhook(rawBody, header, secret) {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(
    header.split(',').map(p => p.split('=')).filter(p => p.length === 2)
  );
  const sigs = header.split(',').filter(p => p.startsWith('v1=')).map(p => p.slice(3));
  const t = parts.t;
  if (!t || !sigs.length) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return sigs.some(s => s.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected)));
}

module.exports = { enabled, testCheckoutAllowed, createCheckoutSession, retrieveSession, refund, verifyWebhook };
