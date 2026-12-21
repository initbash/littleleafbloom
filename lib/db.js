'use strict';
// Small JSON-file database. Whole DB lives in memory and is written to disk
// atomically (write temp file, then rename) after every change.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = require('./paths').DATA;
const DB_FILE = path.join(DATA_DIR, 'db.json');

const EMPTY = () => ({
  products: [],
  customers: [],
  carts: [],
  orders: [],
  admins: [],
  meta: { orderSeq: 1000 }
});

let state = null;
let writeTimer = null;

function load() {
  if (state) return state;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(DB_FILE)) {
    state = Object.assign(EMPTY(), JSON.parse(fs.readFileSync(DB_FILE, 'utf8')));
  } else {
    state = EMPTY();
    flush();
  }
  return state;
}

function flush() {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

// Coalesce bursts of writes; always flushed within 50 ms.
function save() {
  if (writeTimer) return;
  writeTimer = setTimeout(() => { writeTimer = null; flush(); }, 50);
}

function saveNow() {
  if (writeTimer) { clearTimeout(writeTimer); writeTimer = null; }
  flush();
}

process.on('exit', () => { if (writeTimer) flush(); });

function id(prefix) {
  return prefix + '_' + crypto.randomBytes(9).toString('base64url');
}

function token() {
  return crypto.randomBytes(24).toString('base64url');
}

module.exports = {
  get data() { return load(); },
  save,
  saveNow,
  id,
  token,
  DATA_DIR
};
