'use strict';
// Order emails. Sent through any SMTP service (Resend, Postmark, Amazon SES, ...)
// configured in .env. Without SMTP settings, emails are saved to data/outbox as .eml
// files (open them in Mail/Outlook) so the design and links can be checked locally.
const fs = require('fs');
const path = require('path');
const ejs = require('ejs');
const db = require('./db');
const util = require('./util');

const VIEWS = path.join(__dirname, '..', 'views', 'email');
const OUTBOX = path.join(db.DATA_DIR, 'outbox');
const LOGO = path.join(__dirname, '..', 'public', 'img', 'logo-email.png');

const from = () => process.env.MAIL_FROM || 'Little Leaf Bloom <orders@littleleafbloom.com>';
const configured = () => !!process.env.SMTP_HOST;
const siteUrl = () => (process.env.SITE_URL || `http://localhost:${Number(process.env.PORT) || 3000}`).replace(/\/+$/, '');

let transport = null;
function getTransport() {
  if (transport) return transport;
  const nodemailer = require('nodemailer');
  if (configured()) {
    const port = Number(process.env.SMTP_PORT) || 587;
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      requireTLS: port !== 465 && process.env.SMTP_REQUIRE_TLS !== 'false',
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined
    });
  } else {
    transport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' });
  }
  return transport;
}

async function send({ to, subject, html, text }) {
  const msg = {
    from: from(), to, subject, html, text,
    replyTo: process.env.MAIL_REPLY_TO || undefined,
    attachments: fs.existsSync(LOGO) ? [{ filename: 'logo.png', path: LOGO, cid: 'llb-logo' }] : []
  };
  const info = await getTransport().sendMail(msg);
  if (!configured()) {
    fs.mkdirSync(OUTBOX, { recursive: true });
    const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${String(to).replace(/[^a-z0-9@._-]/gi, '_')}`;
    fs.writeFileSync(path.join(OUTBOX, name + '.eml'), info.message);
    return { preview: path.join('data', 'outbox', name + '.eml') };
  }
  return { id: info.messageId };
}

/* ---------------- order confirmation ---------------- */

function orderEmailData(order) {
  const store = require('./store');
  const base = siteUrl();
  const library = store.libraryForOrders([order]).map(({ product: p }) => ({
    title: p.title,
    category: (util.CATEGORIES[p.category] || {}).label || p.category,
    comingSoon: store.isComingSoon(p),
    bundle: p.category === 'bundle',
    files: store.isComingSoon(p) ? [] : (p.files || []).map(f => ({ name: f.name, size: util.fmtBytes(f.size), url: `${base}/dl/${order.accessToken}/${p.id}/${f.id}` }))
  }));
  return {
    order, library, money: util.money,
    firstName: String(order.name || '').trim().split(/\s+/)[0] || 'there',
    orderUrl: `${base}/order/${order.accessToken}`,
    accountUrl: `${base}/account`,
    shopUrl: `${base}/shop`,
    siteUrl: base,
    date: new Date(order.paidAt || order.createdAt).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
  };
}

async function sendOrderConfirmation(order, { force = false } = {}) {
  if (!order || order.status !== 'paid' || !order.email) return null;
  if (order.confirmation && order.confirmation.sentAt && !force) return null;
  const data = orderEmailData(order);
  const subject = order.gift
    ? 'Your free gift from Little Leaf Bloom is ready'
    : `Your Little Leaf Bloom order ${order.number}`;
  const record = { at: new Date().toISOString(), to: order.email };
  try {
    const html = await ejs.renderFile(path.join(VIEWS, 'order.ejs'), data);
    const text = await ejs.renderFile(path.join(VIEWS, 'order-text.ejs'), data);
    const r = await send({ to: order.email, subject, html, text });
    Object.assign(record, { ok: true, preview: r.preview || null });
    order.confirmation = { sentAt: record.at, to: order.email, preview: r.preview || null, error: null };
  } catch (e) {
    console.error(`Order email ${order.number} failed:`, e.message);
    Object.assign(record, { ok: false, error: e.message });
    order.confirmation = Object.assign({}, order.confirmation, { error: e.message, failedAt: record.at });
  }
  order.emailLog = (order.emailLog || []).concat(record).slice(-10);
  db.save();
  return record;
}

// Failed or never-sent confirmations for paid orders are retried every 15 minutes
// (for up to 3 days after payment), so a short outage at the email service loses nothing.
let timer = null;
const STARTED = Date.now();
function startRetries() {
  if (timer) return;
  timer = setInterval(() => {
    const cutoff = Date.now() - 3 * 86400000;
    for (const o of db.data.orders) {
      if (o.status !== 'paid' || (o.confirmation && o.confirmation.sentAt)) continue;
      if (!o.paidAt || Date.parse(o.paidAt) < cutoff) continue;
      // Orders paid before email was added are left alone unless a send was attempted.
      if (!o.confirmation && Date.parse(o.paidAt) < STARTED) continue;
      if (o.confirmation && o.confirmation.failedAt && Date.now() - Date.parse(o.confirmation.failedAt) < 14 * 60 * 1000) continue;
      sendOrderConfirmation(o).catch(() => {});
    }
  }, 15 * 60 * 1000);
  timer.unref();
}

async function sendTest(to) {
  const html = await ejs.renderFile(path.join(VIEWS, 'test.ejs'), { siteUrl: siteUrl(), from: from() });
  return send({ to, subject: 'Little Leaf Bloom test email', html, text: `This is a test email from your Little Leaf Bloom shop (${siteUrl()}). Email sending works.` });
}

module.exports = { configured, from, siteUrl, sendOrderConfirmation, sendTest, startRetries, orderEmailData, OUTBOX };
