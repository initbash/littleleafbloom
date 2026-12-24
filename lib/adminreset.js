'use strict';
// Admin password reset requested from the command line (tools/reset-admin.js).
// The tool writes data/admin-reset.json; the running site applies it within a few
// seconds, so the change isn't lost to the site's in-memory database.
const fs = require('fs');
const path = require('path');
const db = require('./db');

const FILE = path.join(db.DATA_DIR, 'admin-reset.json');
const MAX_AGE_MS = 10 * 60 * 1000;

function apply() {
  let req;
  try { req = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { return null; }
  try { fs.unlinkSync(FILE); } catch (e) { /* already gone */ }
  if (!req || typeof req.passwordHash !== 'string' || !/^\$2[aby]\$\d\d\$/.test(req.passwordHash)) return null;
  if (!(Date.now() - Date.parse(req.at) < MAX_AGE_MS)) { console.warn('Admin password reset ignored: request is older than 10 minutes.'); return null; }
  const a = db.data.admins.find(x => x.id === req.id);
  if (!a) return null;
  a.passwordHash = req.passwordHash;
  a.sessionVersion = (a.sessionVersion || 0) + 1; // signs out every session of this admin
  a.passwordChangedAt = new Date().toISOString();
  db.saveNow();
  console.log(`Admin password reset for "${a.username}".`);
  return a.username;
}

function start() {
  apply();
  setInterval(apply, 3000).unref();
}

module.exports = { FILE, apply, start };
