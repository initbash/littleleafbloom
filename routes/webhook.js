'use strict';
const stripe = require('../lib/stripe');
const store = require('../lib/store');

// Stripe -> POST /stripe/webhook  (event: checkout.session.completed)
module.exports = function webhook(req, res) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  const raw = req.body instanceof Buffer ? req.body.toString('utf8') : '';
  if (!secret || !stripe.verifyWebhook(raw, req.get('stripe-signature'), secret)) {
    return res.status(400).send('Invalid signature');
  }
  let event;
  try { event = JSON.parse(raw); } catch (e) { return res.status(400).send('Bad JSON'); }
  const obj = event.data && event.data.object;
  if ((event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') && obj) {
    const order = store.orderById(obj.metadata && obj.metadata.order_id);
    if (order && store.stripePaysOrder(order, obj)) {
      store.markPaid(order, { provider: 'stripe', sessionId: obj.id, paymentIntent: obj.payment_intent || null });
    }
  }
  if (event.type === 'charge.refunded' && obj) {
    const order = require('../lib/db').data.orders.find(o => o.payment.paymentIntent === obj.payment_intent);
    // Only a full refund marks the order refunded (downloads stop); partial refunds are left to the admin.
    if (order && obj.refunded) { order.status = 'refunded'; require('../lib/db').save(); }
  }
  res.json({ received: true });
};
