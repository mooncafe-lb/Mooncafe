'use strict';
// Test database: SQLite built from the REAL migration files (001, 002, 004), so column names,
// NOT NULL rules and CHECK constraints are the ones the production schema has.
// It wraps node:sqlite with the same interface as server/db.js: query() and withTransaction().
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const MIG = path.join(__dirname, '..', '..', 'migrations');
const JSON_COLUMNS = new Set(['value', 'options']);

function translate(sql) {
  return sql
    .replace(/--[^\n]*/g, '')
    .replace(/\bbigserial PRIMARY KEY\b/g, 'INTEGER PRIMARY KEY AUTOINCREMENT')
    .replace(/\bserial PRIMARY KEY\b/g, 'INTEGER PRIMARY KEY AUTOINCREMENT')
    .replace(/timestamptz/g, 'TEXT').replace(/double precision/g, 'REAL').replace(/\bjsonb\b/g, 'TEXT')
    .replace(/'\[\]'::TEXT/g, "'[]'").replace(/\bbytea\b/g, 'BLOB').replace(/\buuid\b/g, 'TEXT')
    .replace(/DEFAULT now\(\)/g, "DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))")   // same text format the application writes, so ordering by time is consistent
    // 002 relaxes products.price_lbp (ALTER ... DROP NOT NULL cannot run in SQLite)
    .replace(/(price_lbp\s+bigint)\s+NOT NULL\s+(CHECK \(price_lbp >= 0\))/, '$1 $2')
    .replace(/\bbigint\b/g, 'INTEGER');
}

// SQLite cannot ALTER constraints. Where 005 widens one, the same change is applied to the CREATE TABLE text of 001.
function adaptBase(sql, withStaff) {
  if (!withStaff) return sql;
  const s005 = fs.readFileSync(path.join(MIG, '005_staff_and_order_tracking.sql'), 'utf8');
  const list = s005.match(/ADD CONSTRAINT orders_status_check\s+CHECK \(status IN \(([^)]*)\)\)/)[1];
  return sql.replace(/CHECK \(status IN \('whatsapp_prepared'[^)]*\)\)/, `CHECK (status IN (${list}))`)
    .replace(/(email\s+text)\s+NOT NULL/, '$1');
}
let WITH_STAFF = false;
function ddlStatements(file) {
  const raw = fs.readFileSync(path.join(MIG, file), 'utf8');
  const sql = file === '001_init.sql' ? adaptBase(raw, WITH_STAFF) : raw;
  return translate(sql).split(/;\s*\n/).map((s) => s.trim()).filter((s) => /^(CREATE (UNIQUE )?(INDEX|TABLE|VIEW)|ALTER TABLE \w+ ADD COLUMN)/i.test(s))
    .flatMap((s) => {
      // SQLite cannot add a UNIQUE column with ALTER: add the column, then a unique index
      const m = s.match(/^ALTER TABLE (\w+) ADD COLUMN (\w+) (.*) UNIQUE$/i);
      return m ? [`ALTER TABLE ${m[1]} ADD COLUMN ${m[2]} ${m[3]}`, `CREATE UNIQUE INDEX ${m[1]}_${m[2]}_uq ON ${m[1]} (${m[2]})`] : [s];
    });
}

function prepareValue(v) {
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Date) return v.toISOString();
  if (v === undefined) return null;
  return v;
}

function createTestDb({ migrations = ['001_init.sql', '002_menu_structure.sql', '004_admin_security.sql', '005_staff_and_order_tracking.sql', '006_order_tracking.sql', '007_password_reset_and_order_time.sql', '008_loyalty.sql', '009_google_wallet.sql', '010_marketing_phase1.sql'] } = {}) {
  WITH_STAFF = migrations.includes('005_staff_and_order_tracking.sql');
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON');
  for (const file of migrations) for (const stmt of ddlStatements(file)) raw.exec(stmt);
  // SQLite stand-ins for the PostgreSQL append-only triggers of migration 010 (same rule: no UPDATE / DELETE on these two tables)
  if (migrations.includes('010_marketing_phase1.sql')) {
    for (const t of ['marketing_consents', 'marketing_audit']) {
      raw.exec(`CREATE TRIGGER ${t}_no_update BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} is append-only: UPDATE is not allowed'); END`);
      raw.exec(`CREATE TRIGGER ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} is append-only: DELETE is not allowed'); END`);
    }
  }
  // SQLite stand-in for the PostgreSQL trigger of migration 007 (same rule: a given daily number / date never changes)
  if (migrations.includes('007_password_reset_and_order_time.sql')) {
    raw.exec(`CREATE TRIGGER orders_keep_daily_number_trg BEFORE UPDATE ON orders FOR EACH ROW WHEN OLD.daily_number IS NOT NULL AND (NEW.daily_number IS NOT OLD.daily_number OR NEW.order_date IS NOT OLD.order_date)
      BEGIN SELECT RAISE(ABORT, 'orders.daily_number and orders.order_date cannot be changed once set'); END`);
  }

  let queue = Promise.resolve();
  function run(sql, params = []) {
    const text = sql.replace(/\$(\d+)/g, '?$1').replace(/::\w+/g, '').replace(/CURRENT_TIMESTAMP/g, "strftime('%Y-%m-%dT%H:%M:%fZ','now')");
    const stmt = raw.prepare(text);
    const args = params.map(prepareValue);
    const returning = /\bRETURNING\b/i.test(text) || /^\s*(SELECT|WITH)/i.test(text);
    if (!returning) { stmt.run(...args); return { rows: [] }; }
    const rows = stmt.all(...args).map((r) => {
      const o = { ...r };
      for (const k of Object.keys(o)) if (JSON_COLUMNS.has(k) && typeof o[k] === 'string' && /^[[{]/.test(o[k])) o[k] = JSON.parse(o[k]);
      return o;
    });
    return { rows };
  }
  const db = {
    raw,
    async query(sql, params) { return run(sql, params); },
    // One connection only: transactions run strictly one after another (PostgreSQL does the same for rows that are locked).
    withTransaction(fn) {
      const job = queue.then(async () => {
        raw.exec('BEGIN');
        try { const out = await fn({ query: async (s, p) => run(s, p) }); raw.exec('COMMIT'); return out; } catch (e) { raw.exec('ROLLBACK'); throw e; }
      });
      queue = job.catch(() => {});
      return job;
    },
  };
  return db;
}

function applyMigration(db, file) { for (const stmt of ddlStatements(file)) db.raw.exec(stmt); }
module.exports = { createTestDb, applyMigration, ddlStatements };
