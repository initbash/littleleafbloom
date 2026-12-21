'use strict';
// Daily backups of everything needed to rebuild the shop: the database (customers,
// accounts, orders, carts, products, settings) and every uploaded file (covers,
// previews and the books themselves).
//
// Each run writes a snapshot named by date. Off-site copies go to any S3-compatible
// storage (Cloudflare R2, Backblaze B2, Amazon S3, ...) configured in .env:
//   <prefix>snapshots/YYYY-MM-DD.json.gz   database + list of files
//   <prefix>files/<sha256>                  each uploaded file, stored once by content
// A local copy of each snapshot is also kept in data/backups. Snapshots older than
// BACKUP_KEEP_DAYS (default 30) are deleted, and so are stored files that no kept
// snapshot needs any more. Restore with restore.bat (tools/restore.js).
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const db = require('./db');

const ROOT = require('./paths').STORAGE; // uploads/ and private/ live here
const LOCAL_DIR = path.join(db.DATA_DIR, 'backups');
const STATUS_FILE = path.join(LOCAL_DIR, 'status.json');
const HASH_CACHE = path.join(LOCAL_DIR, 'hash-cache.json');
const FILE_DIRS = ['uploads/covers', 'uploads/previews', 'private/files'];
const SNAP_RE = /^(\d{4}-\d{2}-\d{2})\.json\.gz$/;

const keepDays = () => Math.max(1, Number(process.env.BACKUP_KEEP_DAYS) || 30);
const backupHour = () => { const h = Number(process.env.BACKUP_HOUR); return h >= 0 && h <= 23 ? h : 3; };
const prefix = () => {
  const p = (process.env.BACKUP_S3_PREFIX === undefined ? 'littleleafbloom/' : process.env.BACKUP_S3_PREFIX).replace(/^\/+/, '');
  return p && !p.endsWith('/') ? p + '/' : p;
};

function remoteConfigured() {
  return !!(process.env.BACKUP_S3_BUCKET && process.env.BACKUP_S3_ACCESS_KEY_ID && process.env.BACKUP_S3_SECRET_ACCESS_KEY);
}

/* ---------------- S3-compatible storage ---------------- */

let s3client = null;
function s3() {
  if (!s3client) {
    const { S3Client } = require('@aws-sdk/client-s3');
    s3client = new S3Client({
      region: process.env.BACKUP_S3_REGION || 'auto',
      endpoint: process.env.BACKUP_S3_ENDPOINT || undefined,
      forcePathStyle: process.env.BACKUP_S3_PATH_STYLE === 'true',
      credentials: { accessKeyId: process.env.BACKUP_S3_ACCESS_KEY_ID, secretAccessKey: process.env.BACKUP_S3_SECRET_ACCESS_KEY },
      // R2 and B2 do not support the newer default checksum headers on every call.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED'
    });
  }
  return s3client;
}
const Bucket = () => process.env.BACKUP_S3_BUCKET;

async function listKeys(sub) {
  const { ListObjectsV2Command } = require('@aws-sdk/client-s3');
  const keys = [];
  let token;
  do {
    const r = await s3().send(new ListObjectsV2Command({ Bucket: Bucket(), Prefix: prefix() + sub, ContinuationToken: token }));
    for (const o of r.Contents || []) keys.push(o.Key);
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);
  return keys;
}
async function putObject(Key, Body, ContentLength, ContentType) {
  const { PutObjectCommand } = require('@aws-sdk/client-s3');
  await s3().send(new PutObjectCommand({ Bucket: Bucket(), Key, Body, ContentLength, ContentType }));
}
async function getObject(Key) {
  const { GetObjectCommand } = require('@aws-sdk/client-s3');
  const r = await s3().send(new GetObjectCommand({ Bucket: Bucket(), Key }));
  return r.Body; // readable stream
}
async function deleteObject(Key) {
  const { DeleteObjectCommand } = require('@aws-sdk/client-s3');
  await s3().send(new DeleteObjectCommand({ Bucket: Bucket(), Key }));
}
async function streamToBuffer(s) {
  const chunks = [];
  for await (const c of s) chunks.push(c);
  return Buffer.concat(chunks);
}

/* ---------------- helpers ---------------- */

function today(d = new Date()) {
  // Local date of the machine running the shop.
  const z = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
}
function daysOld(date) { return (Date.parse(today() + 'T00:00:00Z') - Date.parse(date + 'T00:00:00Z')) / 86400000; }

function readJson(f, fallback) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return fallback; } }
function writeJson(f, v) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(v, null, 2)); fs.renameSync(f + '.tmp', f); }

function status() { return readJson(STATUS_FILE, {}); }
function setStatus(patch) { const s = Object.assign(status(), patch); writeJson(STATUS_FILE, s); return s; }

function hashFile(full) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(full).on('data', d => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}

// Every uploaded file with its content hash (cached by size + modified time).
async function collectFiles() {
  const cache = readJson(HASH_CACHE, {});
  const next = {};
  const files = [];
  for (const dir of FILE_DIRS) {
    const abs = path.join(ROOT, dir);
    if (!fs.existsSync(abs)) continue;
    for (const name of fs.readdirSync(abs)) {
      const full = path.join(abs, name);
      const st = fs.statSync(full);
      if (!st.isFile()) continue;
      const rel = dir + '/' + name;
      const sig = `${st.size}:${st.mtimeMs}`;
      const sha256 = cache[rel] && cache[rel].sig === sig ? cache[rel].sha256 : await hashFile(full);
      next[rel] = { sig, sha256 };
      files.push({ path: rel, size: st.size, sha256 });
    }
  }
  writeJson(HASH_CACHE, next);
  return files;
}

function localSnapshots() {
  if (!fs.existsSync(LOCAL_DIR)) return [];
  return fs.readdirSync(LOCAL_DIR).map(n => (n.match(SNAP_RE) || [])[1]).filter(Boolean).sort().reverse()
    .map(date => ({ date, size: fs.statSync(path.join(LOCAL_DIR, date + '.json.gz')).size }));
}
function localSnapshotPath(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return null;
  const f = path.join(LOCAL_DIR, date + '.json.gz');
  return fs.existsSync(f) ? f : null;
}

/* ---------------- one backup run ---------------- */

let running = null;

function run(reason) {
  if (!running) running = doRun(reason).finally(() => { running = null; });
  return running;
}

async function doRun(reason) {
  const started = new Date();
  const date = today(started);
  setStatus({ lastAttemptAt: started.toISOString(), running: true });
  const result = { date, reason: reason || 'scheduled', local: false, remote: remoteConfigured() ? false : null, uploaded: 0, deleted: 0 };
  try {
    db.saveNow();
    const files = await collectFiles();
    const snapshot = { version: 1, createdAt: started.toISOString(), site: 'littleleafbloom', db: JSON.parse(JSON.stringify(db.data)), files };
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(snapshot)));

    // Local copy.
    fs.mkdirSync(LOCAL_DIR, { recursive: true });
    fs.writeFileSync(path.join(LOCAL_DIR, date + '.json.gz.tmp'), gz);
    fs.renameSync(path.join(LOCAL_DIR, date + '.json.gz.tmp'), path.join(LOCAL_DIR, date + '.json.gz'));
    for (const s of localSnapshots()) if (daysOld(s.date) >= keepDays()) fs.unlinkSync(path.join(LOCAL_DIR, s.date + '.json.gz'));
    result.local = true;

    // Off-site copy.
    if (remoteConfigured()) {
      const have = new Set((await listKeys('files/')).map(k => k.slice((prefix() + 'files/').length)));
      for (const f of files) {
        if (have.has(f.sha256)) continue;
        const full = path.join(ROOT, f.path);
        await putObject(prefix() + 'files/' + f.sha256, fs.createReadStream(full), f.size, 'application/octet-stream');
        have.add(f.sha256);
        result.uploaded++;
      }
      // The snapshot goes up last, so a snapshot never points at a file that is missing.
      await putObject(prefix() + 'snapshots/' + date + '.json.gz', gz, gz.length, 'application/gzip');

      // Retention: old snapshots, then files no kept snapshot refers to.
      const snaps = (await listKeys('snapshots/')).map(k => ({ key: k, date: (k.slice((prefix() + 'snapshots/').length).match(SNAP_RE) || [])[1] })).filter(s => s.date);
      const keep = [];
      for (const s of snaps) {
        if (daysOld(s.date) >= keepDays()) { await deleteObject(s.key); result.deleted++; } else keep.push(s);
      }
      const needed = new Set(files.map(f => f.sha256));
      for (const s of keep) {
        if (s.date === date) continue;
        const other = JSON.parse(zlib.gunzipSync(await streamToBuffer(await getObject(s.key))));
        for (const f of other.files || []) needed.add(f.sha256);
      }
      for (const h of have) {
        if (!needed.has(h)) { await deleteObject(prefix() + 'files/' + h); result.deleted++; }
      }
      result.remote = true;
    }
    const s = setStatus({ running: false, lastOkAt: new Date().toISOString(), lastOkDate: date, lastError: null, lastErrorAt: null, last: result, fileCount: files.length, totalBytes: files.reduce((n, f) => n + f.size, 0) });
    console.log(`Backup ${date}: saved locally${result.remote ? `, off-site (${result.uploaded} new files uploaded)` : ' (off-site storage not set up)'}.`);
    return s;
  } catch (e) {
    console.error('Backup failed:', e.message);
    setStatus({ running: false, lastError: e.message, lastErrorAt: new Date().toISOString(), last: result });
    throw e;
  }
}

/* ---------------- schedule ---------------- */

// Checked every 10 minutes: once a day after BACKUP_HOUR (local time), and straight away
// after a start-up if the last good backup is from an earlier day. A failed run is
// retried after an hour.
function due(now = new Date()) {
  const s = status();
  const doneToday = s.lastOkDate === today(now) && !(remoteConfigured() && !(s.last && s.last.remote));
  if (doneToday) return false;
  if (s.lastErrorAt && now - Date.parse(s.lastErrorAt) < 60 * 60 * 1000) return false;
  if (now.getHours() >= backupHour()) return true;
  // Before the usual hour: catch up only if yesterday's backup was missed.
  return !s.lastOkDate || s.lastOkDate < today(new Date(now.getTime() - 86400000));
}

let timer = null;
function start() {
  if (process.env.BACKUP_ENABLED === 'false' || timer) return;
  const tick = () => { if (due()) run('scheduled').catch(() => {}); };
  setTimeout(tick, 15 * 1000).unref();
  timer = setInterval(tick, 10 * 60 * 1000);
  timer.unref();
}

module.exports = { run, start, due, status, remoteConfigured, localSnapshots, localSnapshotPath, keepDays, backupHour, prefix, listKeys, getObject, streamToBuffer, LOCAL_DIR, ROOT, FILE_DIRS, SNAP_RE, today };
