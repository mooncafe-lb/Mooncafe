'use strict';
// Checks on the migration files themselves: ordering, no destructive statements, and that applying 002 and 004
// on a database that already holds data keeps every existing row.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createTestDb, applyMigration } = require('./helpers/db');

const DIR = path.join(__dirname, '..', 'migrations');
const files = fs.readdirSync(DIR).filter((f) => /^\d+_.+\.sql$/.test(f)).sort();

test('migration files are numbered 001..010 with no gaps and no duplicates', () => {
  assert.deepEqual(files, ['001_init.sql', '002_menu_structure.sql', '003_seed_menu.sql', '004_admin_security.sql', '005_staff_and_order_tracking.sql', '006_order_tracking.sql', '007_password_reset_and_order_time.sql', '008_loyalty.sql', '009_google_wallet.sql', '010_marketing_phase1.sql']);
});

test('002, 003 and 004 contain no DROP TABLE/COLUMN, TRUNCATE or DELETE', () => {
  for (const f of files.slice(1)) {
    // triggers and REVOKE statements that FORBID changes mention UPDATE/DELETE/TRUNCATE on purpose (010): they protect data, they do not change it
    const sql = fs.readFileSync(path.join(DIR, f), 'utf8').replace(/--[^\n]*/g, '').replace(/CREATE TRIGGER[^;]*;/gi, '').replace(/REVOKE[^;]*;/gi, '');
    assert.ok(!/\b(DROP\s+(TABLE|COLUMN|INDEX|SCHEMA|DATABASE)|TRUNCATE|DELETE\s+FROM)\b/i.test(sql), `${f} has a destructive statement`);
  }
  // the only constraints relaxed: products.price_lbp and admins.email may be empty (unpriced Coffee, username-only staff);
  // the only constraint replaced: orders.status gets a wider list (found by its content, see 005)
  const all = files.slice(1).map((f) => fs.readFileSync(path.join(DIR, f), 'utf8').replace(/--[^\n]*/g, '')).join('\n');
  assert.deepEqual([...all.matchAll(/ALTER TABLE (\w+) ALTER COLUMN (\w+) (.*?);/g)].map((m) => m.slice(1, 4).join(' ')), ['products price_lbp DROP NOT NULL', 'admins email DROP NOT NULL']);
  // UPDATE statements touch only the settings table
  assert.deepEqual([...new Set([...all.matchAll(/^\s*UPDATE\s+(\w+)/gim)].map((m) => m[1]))], ['settings']);
});

test('002 and 004 keep every existing row (admins, settings, images, products, orders and their items)', async () => {
  const db = createTestDb({ migrations: ['001_init.sql'] });
  await db.query("INSERT INTO admins (email, password_hash) VALUES ('owner@moon.cafe', 'hash')");
  await db.query("INSERT INTO settings (key, value) VALUES ('store', '{\"name_en\":\"Moon Cafe\",\"hours\":\"daily\"}')");
  await db.query("INSERT INTO images (mime, data) VALUES ('image/png', x'89504e47')");
  await db.query("INSERT INTO categories (name_ar, name_en, sort_order) VALUES ('قهوة', 'Coffee', 1)");
  await db.query("INSERT INTO products (category_id, name_ar, name_en, price_lbp, sort_order) VALUES (1, 'اسبريسو', 'Espresso', 90000, 1), (1, 'شاي', 'Tea', 0, 2)");
  await db.query("INSERT INTO orders (public_code, customer_name, phone, fulfillment, subtotal_lbp, delivery_fee_lbp, total_lbp, status) VALUES ('MC-OLD111', 'Old Customer', '+96171000000', 'pickup', 90000, 0, 90000, 'confirmed')");
  await db.query("INSERT INTO order_items (order_id, product_id, name_ar, name_en, unit_price_lbp, quantity, line_total_lbp) VALUES (1, 1, 'اسبريسو', 'Espresso', 90000, 1, 90000)");
  const count = async (t) => Number((await db.query(`SELECT count(*) AS n FROM ${t}`)).rows[0].n);
  const before = Object.fromEntries(await Promise.all(['admins', 'settings', 'images', 'categories', 'products', 'orders', 'order_items'].map(async (t) => [t, await count(t)])));

  applyMigration(db, '002_menu_structure.sql');
  applyMigration(db, '004_admin_security.sql');
  applyMigration(db, '005_staff_and_order_tracking.sql');
  applyMigration(db, '006_order_tracking.sql');
  applyMigration(db, '007_password_reset_and_order_time.sql');
  // the two portable data statements of 002 (the rest is PostgreSQL-only and is covered by the dry-run on Render)
  await db.query("INSERT INTO product_sizes (product_id, name_ar, name_en, price_lbp, sort_order) SELECT p.id, 'عادي', 'Regular', NULLIF(p.price_lbp, 0), 0 FROM products p WHERE NOT EXISTS (SELECT 1 FROM product_sizes s WHERE s.product_id = p.id)");
  await db.query('INSERT INTO order_status_history (order_id, status, created_at) SELECT id, status, created_at FROM orders');

  for (const [t, n] of Object.entries(before)) assert.equal(await count(t), n, `${t} row count changed`);
  assert.equal((await db.query('SELECT email, password_hash FROM admins')).rows[0].password_hash, 'hash');
  const admin = (await db.query('SELECT role, is_active, failed_attempts, locked_until FROM admins')).rows[0];
  assert.deepEqual([admin.role, admin.is_active, admin.failed_attempts, admin.locked_until], ['owner', 1, 0, null]);
  const a5 = (await db.query('SELECT username, full_name, last_activity_at, created_by FROM admins')).rows[0];
  assert.deepEqual([a5.username, a5.full_name, a5.last_activity_at, a5.created_by], [null, '', null, null]);
  const o5 = (await db.query('SELECT assigned_to, assigned_name, assigned_at, status FROM orders')).rows[0];
  assert.deepEqual([o5.assigned_to, o5.assigned_name, o5.assigned_at, o5.status], [null, '', null, 'confirmed']);   // old orders stay unassigned with their old status
  const h5 = (await db.query('SELECT event, actor_name, target_name FROM order_status_history')).rows[0];
  assert.deepEqual([h5.event, h5.actor_name, h5.target_name], ['status', '', '']);   // the existing admin stays valid
  assert.equal((await db.query("SELECT value FROM settings WHERE key='store'")).rows[0].value.hours, 'daily');
  const sizes = (await db.query('SELECT p.name_en, s.name_en AS size, s.price_lbp FROM product_sizes s JOIN products p ON p.id = s.product_id ORDER BY p.id')).rows;
  assert.deepEqual(sizes.map((r) => [r.name_en, r.size, r.price_lbp]), [['Espresso', 'Regular', 90000], ['Tea', 'Regular', null]]);   // old price kept; price 0 becomes "unset"
  const order = (await db.query('SELECT language, request_id, whatsapp_message FROM orders')).rows[0];
  assert.deepEqual([order.language, order.request_id, order.whatsapp_message], ['ar', null, null]);
  assert.equal((await db.query('SELECT status FROM order_status_history')).rows[0].status, 'confirmed');
  assert.equal((await db.query('SELECT size_name_en, special_instructions FROM order_items')).rows[0].special_instructions, '');
  const o6 = (await db.query('SELECT order_date, daily_number, tracking_token, rating, rating_comment, rated_at, public_code, total_lbp FROM orders')).rows[0];
  assert.deepEqual([o6.order_date, o6.daily_number, o6.tracking_token, o6.rating, o6.rating_comment, o6.rated_at], [null, null, null, null, '', null]);   // old orders are left exactly as they were
  assert.deepEqual([o6.public_code, o6.total_lbp], ['MC-OLD111', 90000]);
  assert.equal((await db.query('SELECT count(*) AS n FROM order_counters')).rows[0].n, 0);
  assert.equal((await db.query('SELECT thumb, sha256 FROM images')).rows[0].thumb, null);
});

test('005 finds the CHECK constraints by the column they restrict (not by their text or name) and touches nothing else', () => {
  const sql = fs.readFileSync(path.join(DIR, '005_staff_and_order_tracking.sql'), 'utf8').replace(/--[^\n]*/g, '');
  assert.ok(!/LIKE\s+'%/i.test(sql), 'must not search constraint text');
  assert.ok(sql.includes("conkey = ARRAY[role_col]") && sql.includes("conkey = ARRAY[status_col]"));
  const drops = [...sql.matchAll(/DROP CONSTRAINT/g)].length;
  assert.equal(drops, 2);                                                                  // only the two catalog-driven loops
  assert.equal([...sql.matchAll(/EXECUTE format\('ALTER TABLE (admins|orders) DROP CONSTRAINT %I', c\.conname\)/g)].length, 2);
  assert.ok(!/DELETE\s+FROM|TRUNCATE|DROP\s+(TABLE|COLUMN|INDEX)|^\s*UPDATE\b/im.test(sql));
  assert.deepEqual([...sql.matchAll(/ON DELETE (\w+ \w+)/g)].map((m) => m[1]), ['SET NULL', 'SET NULL']);
  // the new lists: roles include 'owner' (existing admin keeps working); statuses are a superset of the 001 list
  const roles = sql.match(/ADD CONSTRAINT admins_role_check CHECK \(role IN \(([^)]*)\)\)/)[1].match(/'(\w+)'/g).map((x) => x.slice(1, -1));
  assert.deepEqual(roles, ['owner', 'super_admin', 'manager', 'staff']);
  const next = sql.match(/ADD CONSTRAINT orders_status_check\s+CHECK \(status IN \(([^)]*)\)\)/)[1].match(/'(\w+)'/g).map((x) => x.slice(1, -1));
  const old = fs.readFileSync(path.join(DIR, '001_init.sql'), 'utf8').match(/CHECK \(status IN \(([^)]*)\)\)/)[1].match(/'(\w+)'/g).map((x) => x.slice(1, -1));
  assert.deepEqual(next, ['whatsapp_prepared', 'confirmed', 'preparing', 'ready', 'out_for_delivery', 'completed', 'cancelled']);
  for (const status of old) assert.ok(next.includes(status), `${status} must stay valid`);
  // the data guards run before anything is dropped
  assert.ok(sql.indexOf('role NOT IN') < sql.indexOf('DROP CONSTRAINT') && sql.indexOf('status NOT IN') < sql.indexOf('DROP CONSTRAINT'));
});

test('006 is additive: a counter table, new nullable columns and indexes; no data statements', () => {
  const sql = fs.readFileSync(path.join(DIR, '006_order_tracking.sql'), 'utf8').replace(/--[^\n]*/g, '');
  assert.ok(!/DELETE\s+FROM|TRUNCATE|DROP\s|^\s*UPDATE\b|^\s*INSERT\b/im.test(sql));
  assert.deepEqual([...sql.matchAll(/^CREATE TABLE (\w+)/gim)].map((m) => m[1]), ['order_counters']);
  assert.deepEqual([...sql.matchAll(/ALTER TABLE orders ADD COLUMN (\w+)/g)].map((m) => m[1]), ['order_date', 'daily_number', 'tracking_token', 'rating', 'rating_comment', 'rated_at']);
  // the daily number alone is never unique: uniqueness is (order_date, daily_number); the token has its own unique index
  assert.match(sql, /CREATE UNIQUE INDEX orders_order_date_number_uq\s+ON orders \(order_date, daily_number\)/);
  assert.match(sql, /CREATE UNIQUE INDEX orders_tracking_token_uq\s+ON orders \(tracking_token\)/);
  assert.ok(!/UNIQUE[^\n]*\(daily_number\)/.test(sql));
});

test('007 is additive: one table, one nullable column, one guard trigger; tokens are never stored in clear', () => {
  const sql = fs.readFileSync(path.join(DIR, '007_password_reset_and_order_time.sql'), 'utf8').replace(/--[^\n]*/g, '');
  assert.ok(!/DELETE\s+FROM|TRUNCATE|DROP\s|^\s*INSERT\b/im.test(sql));
  assert.deepEqual([...sql.matchAll(/^CREATE TABLE (\w+)/gim)].map((m) => m[1]), ['admin_password_resets']);
  assert.deepEqual([...sql.matchAll(/ALTER TABLE orders ADD COLUMN (\w+ \w+)/g)].map((m) => m[1]), ['order_time time']);
  assert.match(sql, /token_hash\s+text NOT NULL UNIQUE/); assert.ok(!/\btoken\s+text/.test(sql));       // only a hash column exists
  assert.match(sql, /expires_at\s+timestamptz NOT NULL/); assert.match(sql, /used_at\s+timestamptz/);
  assert.match(sql, /CREATE TRIGGER orders_keep_daily_number_trg BEFORE UPDATE ON orders/);
  assert.ok(!/^\s*UPDATE\s+\w+\s+SET/im.test(sql));                                                       // no data is rewritten
});

test('a daily number can never be changed after it was given (database guard) and order_time is stored with it', async () => {
  const { freshDb } = require('./helpers/fixtures');
  const orders = require('../server/lib/orders');
  const { loadAll } = require('../server/lib/settings');
  const db = await freshDb();
  const mango = (await db.query("SELECT p.id, s.id AS sid FROM products p JOIN product_sizes s ON s.product_id=p.id WHERE p.name_en='Mango' AND s.name_en='Large'")).rows[0];
  const r = await orders.createOrder(db, await loadAll(db), { customer_name: 'Sara', phone: '71123456', fulfillment: 'pickup', items: [{ product_id: mango.id, size_id: mango.sid, quantity: 1 }] }, new Date('2026-11-04T11:45:30Z'), { tracking: true, orderTime: true, baseUrl: 'https://moon.test' });
  const row = (await db.query('SELECT order_date, order_time, daily_number, created_at FROM orders')).rows[0];
  assert.deepEqual([row.order_date, row.order_time, row.daily_number], ['2026-11-04', '13:45:30', 1]);        // date, local time and daily number are three separate columns
  assert.equal(new Date(row.created_at).toISOString(), '2026-11-04T11:45:30.000Z');
  await assert.rejects(db.query('UPDATE orders SET daily_number = 9 WHERE id = $1', [r.internal_id]), /cannot be changed/);
  await assert.rejects(db.query("UPDATE orders SET order_date = '2026-11-05' WHERE id = $1", [r.internal_id]), /cannot be changed/);
  await db.query("UPDATE orders SET status = 'confirmed', notes = 'x' WHERE id = $1", [r.internal_id]);        // everything else can still change
  assert.equal((await db.query('SELECT daily_number FROM orders')).rows[0].daily_number, 1);
  await db.query("INSERT INTO orders (public_code, customer_name, phone, fulfillment, subtotal_lbp, delivery_fee_lbp, total_lbp) VALUES ('MC-OLD222','x','+9617','pickup',1,0,1)");
  await db.query("UPDATE orders SET notes = 'old' WHERE public_code = 'MC-OLD222'");                           // old orders (no number yet) are not blocked
  const src = ['orders.js', 'adminService.js', 'staff.js', 'tracking.js', 'users.js'].map((f) => fs.readFileSync(path.join(__dirname, '..', 'server', 'lib', f), 'utf8')).join('\n');
  assert.ok(!/UPDATE orders SET[^`'"]*(daily_number|order_date|order_time)/.test(src));                      // the application never writes these after creation
});

test('008 is additive: only new loyalty tables and indexes; the ledger cannot go negative or repeat an order', () => {
  const sql = fs.readFileSync(path.join(DIR, '008_loyalty.sql'), 'utf8').replace(/--[^\n]*/g, '');
  assert.ok(!/DELETE\s+FROM|TRUNCATE|DROP\s|^\s*UPDATE\b|^\s*INSERT\b|ALTER\s+TABLE/im.test(sql));                     // no existing table is touched
  assert.deepEqual([...sql.matchAll(/^CREATE TABLE (\w+)/gim)].map((m) => m[1]), ['loyalty_accounts', 'loyalty_transactions', 'loyalty_redemptions']);
  assert.match(sql, /points_balance\s+integer NOT NULL DEFAULT 0 CHECK \(points_balance >= 0\)/); assert.match(sql, /phone\s+text NOT NULL UNIQUE/);
  assert.match(sql, /CREATE UNIQUE INDEX loyalty_earn_once\s+ON loyalty_transactions \(order_id\)\s+WHERE type = 'earn'/);
  assert.match(sql, /CREATE UNIQUE INDEX loyalty_redeem_once/); assert.match(sql, /CREATE UNIQUE INDEX loyalty_refund_once/);
  assert.match(sql, /type\s+text NOT NULL CHECK \(type IN \('earn', 'redeem', 'adjust', 'refund'\)\)/);
});

test('009 is additive and holds no secrets: one table, one index, nothing existing is touched', () => {
  const sql = fs.readFileSync(path.join(DIR, '009_google_wallet.sql'), 'utf8').replace(/--[^\n]*/g, '');
  assert.ok(!/DELETE\s+FROM|TRUNCATE|DROP\s|^\s*UPDATE\b|^\s*INSERT\b|ALTER\s+TABLE/im.test(sql));
  assert.deepEqual([...sql.matchAll(/^CREATE TABLE (\w+)/gim)].map((m) => m[1]), ['wallet_passes']);
  assert.match(sql, /account_id\s+bigint NOT NULL UNIQUE REFERENCES loyalty_accounts\(id\)/);
  for (const col of ['member_code', 'object_suffix', 'barcode_value']) assert.match(sql, new RegExp(`${col}\\s+text\\s+NOT NULL UNIQUE`));
  assert.ok(!/phone|private_key|secret|password|token\b/i.test(sql.replace(/barcode_value|the phone number is never shown/gi, '')));          // no personal or secret column
  const all = fs.readFileSync(path.join(DIR, '009_google_wallet.sql'), 'utf8'); assert.ok(!/BEGIN (RSA )?PRIVATE KEY/.test(all));
});
