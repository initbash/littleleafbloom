'use strict';
// Restores the shop from a backup: database + uploaded files.
//   node tools/restore.js                 pick a backup from a list
//   node tools/restore.js --date 2026-12-20 [--from local|remote] [--yes]
//   node tools/restore.js --list
// Stop the site (close the start.bat window) before restoring.
require('../lib/env');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const http = require('http');
const readline = require('readline');
const backup = require('../lib/backup');
const db = require('../lib/db');

const args = process.argv.slice(2);
const arg = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const flag = name => args.includes(name);
const SAFE_PATH = /^(uploads\/covers|uploads\/previews|private\/files)\/[^/\\]+$/;

function ask(q) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(r => rl.question(q, a => { rl.close(); r(a.trim()); }));
}

function siteRunning() {
  const port = Number(process.env.PORT) || 3000;
  return new Promise(resolve => {
    const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: 1500 }, res => { res.resume(); resolve(true); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

function hashFile(full) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(full).on('data', d => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}

async function listAll() {
  const out = new Map();
  for (const s of backup.localSnapshots()) out.set(s.date, { date: s.date, local: true, remote: false });
  if (backup.remoteConfigured()) {
    for (const k of await backup.listKeys('snapshots/')) {
      const date = (k.slice((backup.prefix() + 'snapshots/').length).match(backup.SNAP_RE) || [])[1];
      if (!date) continue;
      const e = out.get(date) || { date, local: false, remote: false };
      e.remote = true; e.key = k;
      out.set(date, e);
    }
  }
  return [...out.values()].sort((a, b) => b.date.localeCompare(a.date));
}

async function loadSnapshot(entry, from) {
  let gz;
  if ((from === 'remote' || (!from && entry.remote)) && entry.remote) gz = await backup.streamToBuffer(await backup.getObject(entry.key));
  else if (entry.local) gz = fs.readFileSync(backup.localSnapshotPath(entry.date));
  else throw new Error(`Backup ${entry.date} is not available from ${from}.`);
  const snap = JSON.parse(zlib.gunzipSync(gz));
  if (snap.version !== 1 || !snap.db || !Array.isArray(snap.files)) throw new Error('This file is not a Little Leaf Bloom backup.');
  return snap;
}

(async () => {
  const list = await listAll();
  if (!list.length) { console.log('No backups found.' + (backup.remoteConfigured() ? '' : ' (Off-site storage is not set up in .env, so only local backups in data/backups were checked.)')); process.exit(1); }
  console.log('\nBackups (newest first):');
  list.forEach((e, i) => console.log(`  ${String(i + 1).padStart(2)}. ${e.date}   ${[e.remote && 'off-site', e.local && 'local'].filter(Boolean).join(' + ')}`));
  if (flag('--list')) return;

  if (await siteRunning()) {
    console.log('\nThe site is running. Close the start.bat window first, then run the restore again.');
    process.exit(1);
  }

  let entry;
  if (arg('--date')) entry = list.find(e => e.date === arg('--date'));
  else {
    const a = await ask(`\nRestore which backup? Enter its number (1 = ${list[0].date}): `);
    entry = list[(Number(a) || 1) - 1];
  }
  if (!entry) { console.log('No backup with that date or number.'); process.exit(1); }

  const snap = await loadSnapshot(entry, arg('--from'));
  const d = snap.db;
  console.log(`\nBackup ${entry.date} (made ${snap.createdAt}):`);
  console.log(`  ${(d.customers || []).length} customers, ${(d.orders || []).length} orders, ${(d.products || []).length} products, ${snap.files.length} uploaded files`);
  if (!flag('--yes')) {
    const ok = await ask('This replaces the current database. Type YES to continue: ');
    if (ok !== 'YES') { console.log('Cancelled. Nothing was changed.'); return; }
  }

  // Keep the current database next to it, in case this was the wrong backup.
  const dbFile = path.join(db.DATA_DIR, 'db.json');
  fs.mkdirSync(db.DATA_DIR, { recursive: true });
  if (fs.existsSync(dbFile)) {
    const keep = path.join(db.DATA_DIR, `db.before-restore-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    fs.copyFileSync(dbFile, keep);
    console.log(`Current database saved as ${path.relative(backup.ROOT, keep)}`);
  }
  fs.writeFileSync(dbFile + '.tmp', JSON.stringify(d, null, 2));
  fs.renameSync(dbFile + '.tmp', dbFile);

  let restored = 0, present = 0;
  const missing = [];
  for (const f of snap.files) {
    if (!SAFE_PATH.test(f.path) || !/^[a-f0-9]{64}$/.test(f.sha256)) { missing.push(f.path + ' (invalid entry)'); continue; }
    const full = path.join(backup.ROOT, f.path);
    if (fs.existsSync(full) && fs.statSync(full).size === f.size && await hashFile(full) === f.sha256) { present++; continue; }
    if (!backup.remoteConfigured()) { missing.push(f.path); continue; }
    try {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      const body = await backup.getObject(backup.prefix() + 'files/' + f.sha256);
      await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(full + '.part');
        body.on('error', reject).pipe(out).on('error', reject).on('finish', resolve);
      });
      if (await hashFile(full + '.part') !== f.sha256) throw new Error('checksum mismatch');
      fs.renameSync(full + '.part', full);
      restored++;
    } catch (e) {
      try { fs.unlinkSync(full + '.part'); } catch (x) { /* nothing to clean */ }
      missing.push(`${f.path} (${e.message})`);
    }
  }
  console.log(`\nDatabase restored. Files: ${present} already in place, ${restored} downloaded.`);
  if (missing.length) {
    console.log(`${missing.length} file(s) could not be restored:`);
    missing.slice(0, 50).forEach(m => console.log('  ' + m));
  }
  console.log('Start the site again with start.bat.');
})().catch(e => { console.error('\nRestore failed:', e.message); process.exit(1); });
