'use strict';
// Sets a new password for an admin account.
//   node tools/reset-admin.js
// Works while the site is running (Render Shell, or a second window on Windows).
require('../lib/env');
const fs = require('fs');
const http = require('http');
const readline = require('readline');
const bcrypt = require('bcryptjs');
const db = require('../lib/db');
const adminreset = require('../lib/adminreset');

function ask(q, hidden) {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      rl._writeToOutput = s => { if (s.includes(q)) rl.output.write(q); };
    }
    rl.question(q, a => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(a); });
  });
}

function siteRunning() {
  const port = Number(process.env.PORT) || 3000;
  return new Promise(resolve => {
    const req = http.get({ host: '127.0.0.1', port, path: '/healthz', timeout: 1500 }, res => { res.resume(); resolve(true); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const admins = db.data.admins;
  if (!admins.length) { console.log('There are no admin accounts. Open /admin/setup on the site to create one.'); return; }
  console.log('Admin accounts:');
  admins.forEach((a, i) => console.log(`  ${i + 1}. ${a.username}`));
  let a = admins[0];
  if (admins.length > 1) {
    const pick = (await ask('Number or username of the account to reset: ')).trim();
    a = admins[Number(pick) - 1] || admins.find(x => x.username.toLowerCase() === pick.toLowerCase());
    if (!a) { console.log('No such account. Nothing changed.'); process.exitCode = 1; return; }
  }
  console.log(`Resetting the password for "${a.username}".`);
  const p1 = await ask('New password (at least 10 characters, not shown): ', true);
  if (p1.length < 10 || p1.length > 200) { console.log('Password must be 10 to 200 characters. Nothing changed.'); process.exitCode = 1; return; }
  const p2 = await ask('Type it again: ', true);
  if (p1 !== p2) { console.log('Passwords do not match. Nothing changed.'); process.exitCode = 1; return; }

  const request = { id: a.id, passwordHash: await bcrypt.hash(p1, 12), at: new Date().toISOString() };
  fs.writeFileSync(adminreset.FILE, JSON.stringify(request), { mode: 0o600 });

  if (await siteRunning()) {
    for (let i = 0; i < 20 && fs.existsSync(adminreset.FILE); i++) await sleep(500);
    if (fs.existsSync(adminreset.FILE)) {
      console.log('The site did not pick up the change within 10 seconds. Restart the site; it applies the new password on start (within 10 minutes).');
      process.exitCode = 1;
      return;
    }
  } else {
    adminreset.apply();
  }
  console.log(`Done. Sign in at /admin/login as "${a.username}" with the new password. Other sessions of this account are signed out.`);
})().catch(e => { console.error(e.message); process.exitCode = 1; });
