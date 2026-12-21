'use strict';

const CATEGORIES = {
  audiobook: { label: 'Audiobook', plural: 'Audiobooks', pill: 'blue' },
  coloring: { label: 'Coloring Book', plural: 'Coloring Books', pill: 'green' },
  ebook: { label: 'eBook', plural: 'eBooks', pill: 'red' },
  bundle: { label: 'Bundle', plural: 'Bundles', pill: 'yellow' }
};

const CURRENCY = (process.env.CURRENCY || 'usd').toLowerCase();

function money(cents) {
  const v = (Number(cents) || 0) / 100;
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: CURRENCY.toUpperCase() }).format(v);
  } catch (e) {
    return '$' + v.toFixed(2);
  }
}

// "12.99" / "12,99" / "$12.99" -> 1299
function parseMoney(input) {
  if (input === undefined || input === null || input === '') return 0;
  const s = String(input).replace(/[^0-9.,]/g, '').replace(',', '.');
  const n = Math.round(parseFloat(s) * 100);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function slugify(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'item';
}

function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function fmtDay(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

function fmtBytes(n) {
  n = Number(n) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
  return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
function validEmail(e) { return EMAIL_RE.test(String(e || '').trim()); }
function normEmail(e) { return String(e || '').trim().toLowerCase(); }
function validPhone(p) { return /^[+()\-\s.0-9]{6,24}$/.test(String(p || '').trim()) && /\d{6,}/.test(String(p).replace(/\D/g, '')); }

function csvEscape(v) {
  const s = v === undefined || v === null ? '' : String(v);
  // Neutralise spreadsheet formula injection.
  const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
  return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

function toCsv(headers, rows) {
  return [headers.map(csvEscape).join(',')]
    .concat(rows.map(r => r.map(csvEscape).join(',')))
    .join('\r\n') + '\r\n';
}

module.exports = {
  CATEGORIES, CURRENCY, money, parseMoney, slugify, fmtDate, fmtDay, fmtBytes,
  validEmail, normEmail, validPhone, toCsv
};
