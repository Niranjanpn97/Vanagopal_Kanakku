'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const ExcelJS = require('exceljs');
const { createApp } = require('../src/app');
const { hashPassword } = require('../src/auth');
const { connect } = require('../src/db');
const { importWorkbook } = require('../src/excel');

// In-memory backup storage for tests (never touches real storage).
const memStore = () => {
  const files = new Map();
  return { kind: 'memory', files,
    async put(n, b) { if (files.has(n)) throw new Error('exists'); files.set(n, Buffer.from(b)); },
    async get(n) { return files.get(n) || null; } };
};
const store = memStore();

let server, base, db;
before(async () => {
  db = await connect({ databaseUrl: '', dataDir: ':memory:' });
  const app = createApp({ db, setupToken: 'setup-secret-123', secureCookies: false, backupStore: store, cronSecret: 'cron-secret-xyz' });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(async () => { server.close(); await db.close(); });

const json = (method, p, body, cookie) => fetch(`${base}${p}`, {
  method, headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined,
});

test('first-run setup creates the admin exactly once', async () => {
  assert.deepEqual(await (await fetch(`${base}/setup`)).json(), { needs_setup: true, setup_enabled: true });
  assert.equal((await json('POST', '/setup', { setup_token: 'wrong', username: 'admin', password: 'adminpass1' })).status, 403);
  const r = await json('POST', '/setup', { setup_token: 'setup-secret-123', username: 'admin', display_name: 'Admin', password: 'adminpass1' });
  assert.equal(r.status, 200, await r.text());
  assert.equal((await json('POST', '/setup', { setup_token: 'setup-secret-123', username: 'evil', password: 'evilpass1' })).status, 409);
  assert.equal((await (await fetch(`${base}/setup`)).json()).needs_setup, false);
  // seed fixtures for the remaining tests
  await db.run("INSERT INTO users (username, display_name, password_hash, role) VALUES ('owner','Owner',$1,'owner')", [await hashPassword('ownerpass1')]);
  await db.run("INSERT INTO flats (code, owner_name) VALUES ('F1','A'),('F2','B')");
});

async function login(u, p) {
  const r = await fetch(`${base}/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) });
  assert.equal(r.status, 200);
  return r.headers.get('set-cookie').split(';')[0];
}
const call = (cookie, method, p, body) => fetch(`${base}${p}`, {
  method, headers: { cookie, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
});

test('unauthenticated requests are rejected', async () => {
  assert.equal((await fetch(`${base}/transactions`)).status, 401);
  assert.equal((await json('POST', '/transactions', { type: 'EXP' })).status, 401);
});

test('wrong password rejected', async () => {
  const r = await fetch(`${base}/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'nope' }) });
  assert.equal(r.status, 401);
});

test('running balances match the spreadsheet formulas', async () => {
  const c = await login('admin', 'adminpass1');
  const ok = async (b) => { const r = await call(c, 'POST', '/transactions', b); assert.equal(r.status, 201, await r.text()); };
  await ok({ type: 'INC', txn_date: '2026-12-01', month: '2026-12', flat_id: 2, maint_amount: 1500, corpus_amount: 500 });
  await ok({ type: 'EXP', txn_date: '2026-12-01', category_id: 3, description: 'ABC', maint_amount: 1000 });
  await ok({ type: 'INC', txn_date: '2026-12-05', month: '2026-12', flat_id: 1, maint_amount: 1500.5, corpus_amount: 500 });
  await ok({ type: 'EXP', txn_date: '2026-12-06', category_id: 1, corpus_amount: 200 });
  const rows = await (await call(c, 'GET', '/transactions')).json();
  assert.deepEqual(rows.map((r) => [r.running_maint_paise, r.running_corpus_paise]),
    [[150000, 50000], [50000, 50000], [200050, 100000], [200050, 80000]]);
  const s = await (await call(c, 'GET', '/summary')).json();
  assert.equal(s.balances.maint_paise, 200050);
  assert.equal(s.balances.corpus_paise, 80000);
  assert.equal(s.months[0].income_maint_paise, 300050);
  const d = await (await call(c, 'GET', '/dues?month=2026-12')).json();
  assert.deepEqual(d.rows.map((r) => r.status), ['paid', 'paid']);
  const d2 = await (await call(c, 'GET', '/dues?month=2027-01')).json();
  assert.deepEqual(d2.rows.map((r) => r.status), ['unpaid', 'unpaid']);
});

test('validation rejects bad entries', async () => {
  const c = await login('admin', 'adminpass1');
  for (const b of [
    { type: 'INC', txn_date: '2026-12-01', flat_id: 1 },                       // no amount
    { type: 'INC', txn_date: '2026-12-01', flat_id: 99, maint_amount: 10 },     // bad flat
    { type: 'EXP', txn_date: '2026-12-01', category_id: 1, maint_amount: -5 },  // negative
    { type: 'XXX', txn_date: '2026-12-01', maint_amount: 5 },
    { type: 'EXP', txn_date: '12/01/2026', category_id: 1, maint_amount: 5 },
  ]) assert.equal((await call(c, 'POST', '/transactions', b)).status, 400, JSON.stringify(b));
});

test('owner is read-only', async () => {
  const c = await login('owner', 'ownerpass1');
  assert.equal((await call(c, 'GET', '/transactions')).status, 200);
  assert.equal((await call(c, 'GET', '/summary')).status, 200);
  assert.equal((await call(c, 'GET', '/export.xlsx')).status, 200);
  assert.equal((await call(c, 'POST', '/transactions', { type: 'EXP', txn_date: '2026-12-01', category_id: 1, maint_amount: 5 })).status, 403);
  assert.equal((await call(c, 'DELETE', '/transactions/1', {})).status, 403);
  assert.equal((await call(c, 'PUT', '/settings', { monthly_maint_due: 1 })).status, 403);
  assert.equal((await call(c, 'GET', '/users')).status, 403);
  assert.equal((await call(c, 'POST', '/users', { username: 'x', password: 'xxxxxxxx' })).status, 403);
});

test('non-JSON writes are blocked (CSRF guard)', async () => {
  const c = await login('admin', 'adminpass1');
  const r = await fetch(`${base}/transactions`, { method: 'POST', headers: { cookie: c, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'type=EXP' });
  assert.equal(r.status, 415);
});

test('cannot remove last admin', async () => {
  const c = await login('admin', 'adminpass1');
  const r = await call(c, 'PUT', '/users/1', { role: 'owner' });
  assert.equal(r.status, 400);
});

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const upload = (cookie, buf, q = '') => fetch(`${base}/import${q}`, { method: 'POST', headers: { cookie, 'Content-Type': XLSX }, body: buf });

test('re-importing the app\'s own export adds nothing and deletes nothing', async () => {
  const c = await login('admin', 'adminpass1');
  const buf = Buffer.from(await (await call(c, 'GET', '/export.xlsx')).arrayBuffer());
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['Summary', 'Income_Expense', 'Apartment_Info']);
  const before = await (await call(c, 'GET', '/transactions')).json();
  for (const q of ['', '?mode=replace']) { // a stale client asking for "replace" must not delete anything
    const r = await upload(c, buf, q);
    const j = await r.json();
    assert.equal(r.status, 200, JSON.stringify(j));
    assert.equal(j.transactions, 0);
    assert.equal(j.duplicates, before.length);
  }
  const after = await (await call(c, 'GET', '/transactions')).json();
  assert.deepEqual(after.map((t) => t.id), before.map((t) => t.id));
});

test('import never overwrites owner names, and is all-or-nothing', async () => {
  const c = await login('admin', 'adminpass1');
  await call(c, 'PUT', '/flats/1', { owner_name: 'Renamed In App' });
  const buf = Buffer.from(await (await call(c, 'GET', '/export.xlsx')).arrayBuffer());
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf);
  const info = wb.getWorksheet('Apartment_Info');
  info.getCell('B2').value = `${info.getCell('A2').value} - OLD NAME FROM FILE`;
  // Add one new valid entry and one invalid row.
  const ws = wb.getWorksheet('Income_Expense');
  ws.addRow([99, new Date('2027-01-01T00:00:00Z'), new Date('2027-01-05T00:00:00Z'), 'EXP.', null, null, null, 'Plumbing', 'New pipe', 300, null]);
  ws.addRow([100, null, 'not a date', 'EXP.', null, null, null, 'Plumbing', 'Bad row', 10, null]);
  const bad = Buffer.from(await wb.xlsx.writeBuffer());
  const countBefore = (await (await call(c, 'GET', '/transactions')).json()).length;
  const r1 = await upload(c, bad);
  assert.equal(r1.status, 400);
  assert.equal((await (await call(c, 'GET', '/transactions')).json()).length, countBefore, 'nothing imported when a row is bad');
  ws.spliceRows(ws.rowCount, 1); // remove the bad row
  const r2 = await (await upload(c, Buffer.from(await wb.xlsx.writeBuffer()))).json();
  assert.equal(r2.transactions, 1);
  const flats = await (await call(c, 'GET', '/flats')).json();
  assert.equal(flats.find((f) => f.id === 1).owner_name, 'Renamed In App');
});

test('backups: admin-only, cron needs the secret, files restore the same ledger', async () => {
  const owner = await login('owner', 'ownerpass1');
  assert.equal((await call(owner, 'POST', '/backups', {})).status, 403);
  assert.equal((await call(owner, 'GET', '/backups')).status, 403);
  assert.equal((await fetch(`${base}/cron/backup`)).status, 401);
  assert.equal((await fetch(`${base}/cron/backup`, { headers: { authorization: 'Bearer wrong' } })).status, 401);
  const cr = await fetch(`${base}/cron/backup`, { headers: { authorization: 'Bearer cron-secret-xyz' } });
  assert.equal(cr.status, 200);

  const c = await login('admin', 'adminpass1');
  assert.equal((await call(c, 'POST', '/backups', {})).status, 201);
  const list = await (await call(c, 'GET', '/backups')).json();
  assert.equal(list.length, 2);
  assert.deepEqual(list.map((b) => b.reason).sort(), ['manual', 'scheduled']);

  const live = await (await call(c, 'GET', '/summary')).json();
  const full = await (await call(c, 'GET', `/backups/${list[0].id}/download?format=json`)).json();
  assert.equal(full.tables.transactions.length, list[0].txn_count);
  assert.ok(full.tables.users.every((u) => u.password_hash), 'logins included for restore');
  assert.ok(!('sessions' in full.tables));
  // The Excel backup restores to identical balances in a fresh database.
  const xbuf = Buffer.from(await (await call(c, 'GET', `/backups/${list[0].id}/download`)).arrayBuffer());
  const fresh = await connect({ databaseUrl: '', dataDir: ':memory:' });
  await importWorkbook(fresh, xbuf);
  const { balances } = require('../src/ledger');
  assert.deepEqual(await balances(fresh), live.balances);
  await fresh.close();
});

test('owner invites: one-time, flat-bound, view-only, admin-controlled', async () => {
  const admin = await login('admin', 'adminpass1');
  const owner = await login('owner', 'ownerpass1');
  assert.equal((await call(owner, 'POST', '/invites', { flat_id: 2 })).status, 403, 'owners cannot invite');
  assert.equal((await call(owner, 'GET', '/invites')).status, 403);
  assert.equal((await call(admin, 'POST', '/invites', { flat_id: 999 })).status, 400);

  const inv = await (await call(admin, 'POST', '/invites', { flat_id: 2 })).json();
  assert.ok(inv.token && inv.token.length >= 30);
  const stored = await db.get('SELECT token_hash FROM invites WHERE id = $1', [inv.id]);
  assert.notEqual(stored.token_hash, inv.token, 'raw token is not stored');

  assert.equal((await json('POST', '/invite/check', { token: 'nope' })).status, 404);
  const chk = await (await json('POST', '/invite/check', { token: inv.token })).json();
  assert.equal(chk.flat_code, 'F2');

  // bad input and a taken username do not use up the invite
  assert.equal((await json('POST', '/invite/accept', { token: inv.token, display_name: 'B', username: 'x', password: 'longenough1' })).status, 400);
  assert.equal((await json('POST', '/invite/accept', { token: inv.token, display_name: 'B', username: 'admin', password: 'longenough1' })).status, 400);
  assert.equal((await json('POST', '/invite/accept', { token: inv.token, display_name: 'B', username: 'f2-new', password: 'short' })).status, 400);

  // someone trying to sneak in an admin role gets a plain owner login
  const ok = await json('POST', '/invite/accept', { token: inv.token, display_name: 'B Owner', username: 'F2-New', password: 'longenough1', role: 'admin' });
  assert.equal(ok.status, 201, await ok.text());
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  const meNew = await (await call(cookie, 'GET', '/me')).json();
  assert.equal(meNew.username, 'f2-new');
  assert.equal(meNew.role, 'owner');
  assert.equal(meNew.flat_id, 2);
  assert.equal((await call(cookie, 'POST', '/transactions', { type: 'EXP', txn_date: '2026-12-01', category_id: 1, maint_amount: 5 })).status, 403);

  // one-time
  assert.equal((await json('POST', '/invite/check', { token: inv.token })).status, 410);
  assert.equal((await json('POST', '/invite/accept', { token: inv.token, display_name: 'X', username: 'second', password: 'longenough1' })).status, 410);

  // cancelled and expired links don't work; used ones can't be cancelled
  const inv2 = await (await call(admin, 'POST', '/invites', { flat_id: 1 })).json();
  assert.equal((await call(admin, 'POST', `/invites/${inv2.id}/cancel`, {})).status, 200);
  assert.equal((await json('POST', '/invite/accept', { token: inv2.token, display_name: 'X', username: 'cancelled1', password: 'longenough1' })).status, 410);
  assert.equal((await call(admin, 'POST', `/invites/${inv.id}/cancel`, {})).status, 400);
  const inv3 = await (await call(admin, 'POST', '/invites', { flat_id: 1 })).json();
  await db.run('UPDATE invites SET expires_at = $1 WHERE id = $2', [Date.now() - 1000, inv3.id]);
  assert.equal((await json('POST', '/invite/check', { token: inv3.token })).status, 410);

  const list = await (await call(admin, 'GET', '/invites')).json();
  assert.deepEqual(list.map((i) => i.status).sort(), ['cancelled', 'expired', 'used']);
  assert.equal(list.find((i) => i.id === inv.id).used_by_username, 'f2-new');
  assert.ok(!list.some((i) => 'token' in i || 'token_hash' in i), 'list never exposes tokens');
});

test('Owners Shared login: read-only, cannot change password, never admin', async () => {
  const admin = await login('admin', 'adminpass1');
  const r = await call(admin, 'POST', '/users', { username: 'vanagopal-owners', role: 'shared', password: 'groupPass123', flat_id: 1 });
  assert.equal(r.status, 201, await r.text());
  const row = await db.get('SELECT * FROM users WHERE username = $1', ['vanagopal-owners']);
  assert.equal(row.role, 'owner');
  assert.equal(row.shared, true);
  assert.equal(row.flat_id, null, 'shared login is not tied to a flat');
  assert.equal(row.must_change_password, false, 'first person in must not be forced to change it');

  // Two group members signed in at once
  const a = await login('vanagopal-owners', 'groupPass123');
  const b = await login('vanagopal-owners', 'groupPass123');
  const me = await (await call(a, 'GET', '/me')).json();
  assert.equal(me.shared, true);
  for (const p of ['/transactions', '/summary', '/dues', '/export.xlsx', '/flats']) assert.equal((await call(a, 'GET', p)).status, 200, p);

  // Nothing is editable
  assert.equal((await call(a, 'POST', '/transactions', { type: 'EXP', txn_date: '2026-12-01', category_id: 1, maint_amount: 5 })).status, 403);
  assert.equal((await call(a, 'PUT', '/transactions/1', { type: 'EXP', txn_date: '2026-12-01', category_id: 1, maint_amount: 5 })).status, 403);
  assert.equal((await call(a, 'DELETE', '/transactions/1', {})).status, 403);
  assert.equal((await call(a, 'PUT', '/flats/1', { owner_name: 'x' })).status, 403);
  assert.equal((await call(a, 'PUT', '/settings', { monthly_maint_due: 1 })).status, 403);
  assert.equal((await call(a, 'POST', '/invites', { flat_id: 1 })).status, 403);
  assert.equal((await call(a, 'POST', '/backups', {})).status, 403);

  // Cannot change its own password, so nobody can lock the group out
  assert.equal((await call(a, 'POST', '/me/password', { current_password: 'groupPass123', new_password: 'hijacked123' })).status, 403);
  assert.equal((await call(b, 'GET', '/me')).status, 200, 'other members stay signed in');
  await login('vanagopal-owners', 'groupPass123');

  // Can never become admin, even via the admin's edit form
  assert.equal((await call(admin, 'PUT', `/users/${row.id}`, { role: 'admin' })).status, 400);
  await call(admin, 'PUT', `/users/${row.id}`, { flat_id: 2, display_name: 'Owners group' });
  const after = await db.get('SELECT role, shared, flat_id FROM users WHERE id = $1', [row.id]);
  assert.deepEqual({ ...after }, { role: 'owner', shared: true, flat_id: null });

  // Admin rotates the password: everyone using the old one is signed out, new one works without a forced change
  assert.equal((await call(admin, 'PUT', `/users/${row.id}`, { password: 'newGroupPass1' })).status, 200);
  assert.equal((await call(a, 'GET', '/me')).status, 401);
  assert.equal((await call(b, 'GET', '/me')).status, 401);
  const c = await login('vanagopal-owners', 'newGroupPass1');
  assert.equal((await (await call(c, 'GET', '/me')).json()).must_change_password, false);
  // Existing logins are untouched by the new column
  assert.equal((await db.get("SELECT shared FROM users WHERE username = 'owner'")).shared, false);
});

const SAMPLE = process.env.SAMPLE_XLSX;
test('imports the original sample workbook', { skip: !SAMPLE || !fs.existsSync(SAMPLE || '') }, async () => {
  const fresh = await connect({ databaseUrl: '', dataDir: ':memory:' });
  const r = await importWorkbook(fresh, fs.readFileSync(path.resolve(SAMPLE)));
  assert.equal(r.transactions, 2);
  const { balances } = require('../src/ledger');
  assert.deepEqual(await balances(fresh), { maint_paise: 0, corpus_paise: 50000 });
  assert.equal((await fresh.all('SELECT * FROM flats')).length, 8);
  await fresh.close();
});
