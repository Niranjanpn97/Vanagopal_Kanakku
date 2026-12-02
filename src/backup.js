'use strict';
// Backups: a full JSON dump (every table needed to restore, including logins) plus the
// human-readable Excel export, written to storage OUTSIDE the database.
//  - Production: private Vercel Blob store (BLOB_READ_WRITE_TOKEN set by Vercel).
//  - Local/tests: files under data/backups/ (or an injected store).
// Backups are never deleted by the app.
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { exportWorkbook } = require('./excel');
const ledger = require('./ledger');
const { getSettings, audit } = require('./db');

// Tables needed for a complete restore. Sessions and login throttling are deliberately excluded.
const TABLES = ['settings', 'flats', 'categories', 'users', 'transactions', 'audit_log'];

function blobStore() {
  const blob = require('@vercel/blob');
  return {
    kind: 'vercel-blob',
    async put(name, buf, contentType) {
      await blob.put(name, buf, { access: 'private', contentType, addRandomSuffix: false, allowOverwrite: false });
    },
    async get(name) {
      const r = await blob.get(name, { access: 'private', useCache: false });
      if (!r) return null;
      const chunks = [];
      for await (const c of Readable.fromWeb(r.stream)) chunks.push(c);
      return Buffer.concat(chunks);
    },
  };
}

function dirStore(dir) {
  return {
    kind: 'local-dir',
    async put(name, buf) {
      const file = path.join(dir, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, buf, { flag: 'wx' }); // never overwrite
    },
    async get(name) {
      const file = path.join(dir, name);
      return fs.existsSync(file) ? fs.readFileSync(file) : null;
    },
  };
}

function defaultStore() {
  if (process.env.BLOB_READ_WRITE_TOKEN) return blobStore();
  if (process.env.VERCEL) throw new Error('Backup storage is not configured (BLOB_READ_WRITE_TOKEN missing).');
  return dirStore(process.env.BACKUP_DIR || path.join(__dirname, '..', 'data', 'backups'));
}

/** Create a backup. reason: 'scheduled' | 'manual'. Returns the backups row. */
async function createBackup(db, { reason = 'manual', userId = null, store = defaultStore() } = {}) {
  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const base = `backups/${stamp}-${reason}`;

  const dump = { format: 'vanagopal-kanakku-backup', version: 1, created_at: now.toISOString(), reason, tables: {} };
  for (const t of TABLES) dump.tables[t] = await db.all(`SELECT * FROM ${t} ORDER BY 1`);
  const bal = await ledger.balances(db);
  dump.summary = { transactions: dump.tables.transactions.length, users: dump.tables.users.length, ...bal };

  const json = Buffer.from(JSON.stringify(dump, null, 1));
  const xlsx = Buffer.from(await exportWorkbook(db, await getSettings(db)));
  await store.put(`${base}.json`, json, 'application/json');
  await store.put(`${base}.xlsx`, xlsx, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');

  const row = await db.get(`INSERT INTO backups
    (reason, created_by, storage, json_path, xlsx_path, json_bytes, xlsx_bytes, txn_count, maint_paise, corpus_paise)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
  [reason, userId, store.kind, `${base}.json`, `${base}.xlsx`, json.length, xlsx.length,
    dump.summary.transactions, bal.maint_paise, bal.corpus_paise]);
  await audit(db, userId, 'backup', 'backup', row.id, { reason, transactions: row.txn_count });
  return row;
}

module.exports = { createBackup, defaultStore, dirStore, TABLES };
