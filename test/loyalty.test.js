'use strict';
// Loyalty program: earning on completed orders only, once; redemptions; manual changes; permissions; customer privacy.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const path = require('path');
const origResolve = Module._resolveFilename;
Module._resolveFilename = function resolve(request, ...rest) {
  return request === 'express' ? path.join(__dirname, 'helpers', 'mock-express.js') : origResolve.call(this, request, ...rest);
};
const { dispatch } = require('./helpers/mock-express');
const { freshDb, seedMenu, setSetting } = require('./helpers/fixtures');
const { createTestDb } = require('./helpers/db');
const auth = require('../server/lib/auth');
const users = require('../server/lib/users');
const orders = require('../server/lib/orders');
const loyalty = require('../server/lib/loyalty');
const { loadAll } = require('../server/lib/settings');
const { createPublicRouter } = require('../server/lib/publicRouter');
const { createAdminRouter } = require('../server/lib/adminRouter');

const config = { sessionSecret: 's'.repeat(40), setupToken: 'setup-token-123', isProd: false };
const PW = 'correct horse battery';
const H = { 'x-requested-with': 'mc-admin' };
const RULES = { enabled: true, earn_points: 1, per_lbp: 100000, require_verified_phone: true, rewards: [{ id: 'free-coffee', name_ar: 'قهوة مجانية', name_en: 'Free coffee', points_cost: 10, active: true }, { id: 'old', name_ar: 'قديمة', name_en: 'Old', points_cost: 5, active: false }] };

async function shop({ legacy = false, rules = RULES } = {}) {
  let db;
  if (legacy) {
    db = createTestDb({ migrations: ['001_init.sql', '002_menu_structure.sql', '004_admin_security.sql', '005_staff_and_order_tracking.sql', '006_order_tracking.sql', '007_password_reset_and_order_time.sql'] });
    await seedMenu(db); await setSetting(db, 'store_status', { mode: 'force_open', timezone: 'Asia/Beirut' }); await setSetting(db, 'whatsapp', { number: '+96178964984', enabled: true, message_template: '' });
    await setSetting(db, 'delivery', { delivery_enabled: true, pickup_enabled: true, delivery_fee_lbp: 50000, min_order_lbp: 0 });
  } else db = await freshDb();
  await auth.setupFirstAdmin(db, config, { token: 'setup-token-123', email: 'owner@moon.cafe', full_name: 'Rita Owner', password: PW });
  const boss = auth.publicAdmin((await db.query('SELECT id, email, username, full_name, role FROM admins WHERE id = 1')).rows[0]);
  await users.createUser(db, boss, { full_name: 'Mona Manager', username: 'mona', role: 'manager', password: PW });
  await users.createUser(db, boss, { full_name: 'Ahmad Khalil', username: 'ahmad', role: 'staff', password: PW });
  const adm = createAdminRouter({ db, config }); const pub = createPublicRouter({ db, config });
  const as = async (login) => {
    const r = await dispatch(adm, { method: 'POST', url: '/login', headers: H, body: { login, password: PW } });
    const cookies = { mc_session: r.cookiesSet.mc_session.value };
    return (method, url, body) => dispatch(adm, { method, url, body, headers: H, cookies });
  };
  const owner = await as('owner@moon.cafe'); const mona = await as('mona'); const ahmad = await as('ahmad');
  if (rules && !legacy) assert.equal((await owner('PUT', '/settings/loyalty', rules)).statusCode, 200);
  const mango = (await db.query("SELECT p.id, s.id AS sid FROM products p JOIN product_sizes s ON s.product_id=p.id WHERE p.name_en='Mango' AND s.name_en='Large'")).rows[0];
  // 2 x Mango Large = 600,000 LBP of products (+ 50,000 delivery for delivery orders)
  const place = async ({ phone = '71123456', fulfillment = 'pickup', quantity = 2, name = 'Sara Haddad' } = {}) => {
    const r = await orders.createOrder(db, await loadAll(db), { customer_name: name, phone, fulfillment, address: fulfillment === 'delivery' ? 'Sibline road, Wadi El Zayneh' : '', items: [{ product_id: mango.id, size_id: mango.sid, quantity }] }, new Date(), { tracking: true, baseUrl: 'https://moon.test' });
    return { id: r.internal_id, token: (await db.query('SELECT tracking_token FROM orders WHERE id = $1', [r.internal_id])).rows[0].tracking_token };
  };
  const setStatus = async (id, status) => (await owner('PUT', `/orders/${id}/status`, { status })).statusCode;
  const complete = async (o) => { assert.equal(await setStatus(o.id, 'completed'), 200); return o; };
  const me = (token) => dispatch(pub, { method: 'POST', url: '/loyalty/me', body: { token } });
  const redeem = (token, body = {}) => dispatch(pub, { method: 'POST', url: '/loyalty/redeem', body: { token, reward_id: 'free-coffee', ...body } });
  const account = async (phone = '+96171123456') => (await db.query('SELECT * FROM loyalty_accounts WHERE phone = $1', [phone])).rows[0];
  const ledger = async () => (await db.query('SELECT * FROM loyalty_transactions ORDER BY id')).rows;
  const gift = async (points) => { const a = await account(); return (await owner('POST', `/loyalty/accounts/${a.id}/adjust`, { points, reason: 'test gift' })).statusCode; };
  return { db, pub, adm, owner, mona, ahmad, place, setStatus, complete, me, redeem, account, ledger, gift };
}

// ------------------------------------------------------------------------ earning
test('a completed order gives points automatically (from the first order, with no sign-up) and the ledger shows why', async () => {
  const s = await shop();
  assert.equal(await s.account(), undefined);
  const o = await s.complete(await s.place());                                   // 600,000 LBP of products = 6 points
  const a = await s.account();
  assert.deepEqual([a.points_balance, a.lifetime_points, a.name], [6, 6, 'Sara Haddad']);          // account created by itself, keyed by the phone number
  const rows = await s.ledger();
  assert.equal(rows.length, 1); assert.deepEqual([rows[0].type, rows[0].points, rows[0].balance_after, Number(rows[0].order_id)], ['earn', 6, 6, o.id]);
});

test('points come from the products only: the delivery fee is not counted', async () => {
  const s = await shop({ rules: { ...RULES, per_lbp: 50000 } });
  await s.complete(await s.place({ fulfillment: 'delivery' }));                  // products 600,000 / 50,000 = 12 (650,000 with the fee would give 13)
  assert.equal((await s.account()).points_balance, 12);
  assert.equal(loyalty.pointsFor(649999, { per_lbp: 100000, earn_points: 2 }), 12);              // floor(6.49999) = 6 whole units, times 2 points each
});

test('only completed orders earn: cancelled and unfinished orders never do', async () => {
  const s = await shop();
  const a = await s.place(); const b = await s.place(); const c = await s.place({ fulfillment: 'delivery' });
  for (const st of ['confirmed', 'preparing', 'ready']) assert.equal(await s.setStatus(a.id, st), 200);
  assert.equal(await s.setStatus(b.id, 'cancelled'), 200);
  for (const st of ['confirmed', 'out_for_delivery']) assert.equal(await s.setStatus(c.id, st), 200);
  assert.equal(await s.account(), undefined); assert.equal((await s.ledger()).length, 0);
  await s.complete(a);
  assert.equal((await s.account()).points_balance, 6);                            // only now, and only for that order
});

test('updating the status again and again never adds points twice', async () => {
  const s = await shop();
  const o = await s.place();
  await s.complete(o); await s.setStatus(o.id, 'completed'); await s.setStatus(o.id, 'completed');
  assert.equal((await s.account()).points_balance, 6);
  await s.setStatus(o.id, 'preparing'); await s.complete(o); await s.setStatus(o.id, 'cancelled'); await s.complete(o);     // back and forth
  assert.equal((await s.account()).points_balance, 6); assert.equal((await s.ledger()).filter((r) => r.type === 'earn').length, 1);
  await assert.rejects(s.db.query("INSERT INTO loyalty_transactions (account_id, order_id, type, points, balance_after) VALUES (1, $1, 'earn', 6, 12)", [o.id]), /UNIQUE/i);   // the database refuses it too
});

test('five simultaneous attempts to award the same order give the points once', async () => {
  const s = await shop();
  const o = await s.place(); await s.complete(o);
  const results = await Promise.all(Array.from({ length: 5 }, () => s.db.withTransaction((c) => loyalty.awardForOrder(c, o.id))));
  assert.equal(results.filter((r) => r.awarded).length, 0); assert.equal((await s.account()).points_balance, 6);
  const fresh = await s.place({ phone: '03987654' });
  await s.db.query("UPDATE orders SET status = 'completed' WHERE id = $1", [fresh.id]);                    // completed without going through the status route
  const race = await Promise.all(Array.from({ length: 5 }, () => s.db.withTransaction((c) => loyalty.awardForOrder(c, fresh.id))));
  assert.equal(race.filter((r) => r.awarded === 6).length, 1);
  assert.equal((await s.account('+9613987654')).points_balance, 6);
});

test('the same customer in any phone format collects in ONE account; small orders and a disabled program give nothing', async () => {
  const s = await shop();
  for (const phone of ['71123456', '+96171123456', '71 123 456', '0096171123456']) await s.complete(await s.place({ phone }));
  assert.equal((await s.db.query('SELECT count(*) AS n FROM loyalty_accounts')).rows[0].n, 1); assert.equal((await s.account()).points_balance, 24);
  await s.complete(await s.place({ phone: '70555111', quantity: 0 === 1 ? 1 : 1 }));                     // 300,000 LBP = 3 points
  assert.equal((await s.account('+96170555111')).points_balance, 3);
  assert.equal(loyalty.pointsFor(99999, RULES), 0);
  assert.equal((await s.owner('PUT', '/settings/loyalty', { ...RULES, enabled: false })).statusCode, 200);
  await s.complete(await s.place({ phone: '76000111' }));
  assert.equal(await s.account('+96176000111'), undefined);                                                  // program off: no account, no points
  assert.equal((await s.me((await s.db.query('SELECT tracking_token FROM orders LIMIT 1')).rows[0].tracking_token)).body.enabled, false);
});

// ------------------------------------------------------------------------ redemption
test('redeeming needs a confirmed phone number, enough points, and takes exactly the reward cost set on the server', async () => {
  const s = await shop();
  const o = await s.complete(await s.place()); await s.gift(14);                                             // balance 20
  let r = await s.redeem(o.token); assert.equal(r.statusCode, 403); assert.equal(r.body.error, 'phone_not_verified');
  const a = await s.account(); assert.equal(a.points_balance, 20);
  assert.equal((await s.mona('POST', `/loyalty/accounts/${a.id}/verify`)).statusCode, 200);                  // a manager confirms the number
  r = await s.redeem(o.token, { points_cost: 1, points: -1, balance: 999 });                                 // anything the browser invents is ignored
  assert.equal(r.statusCode, 201); assert.deepEqual([r.body.balance, r.body.points_cost], [10, 10]); assert.match(r.body.code, /^MC-[0-9A-F]{10}$/);
  assert.equal((await s.redeem(o.token)).body.balance, 0);
  r = await s.redeem(o.token); assert.equal(r.statusCode, 409); assert.equal(r.body.error, 'insufficient_points');
  assert.equal((await s.redeem(o.token, { reward_id: 'old' })).statusCode, 404);                              // inactive reward
  assert.equal((await s.redeem(o.token, { reward_id: 'nope' })).statusCode, 404);
  assert.equal((await s.account()).points_balance, 0);
});

test('with "confirmed phone required" switched off a customer can redeem without confirmation', async () => {
  const s = await shop({ rules: { ...RULES, require_verified_phone: false } });
  const o = await s.complete(await s.place()); await s.gift(4);
  assert.equal((await s.redeem(o.token)).statusCode, 201);
});

test('simultaneous redeem requests can never spend more than the balance', async () => {
  const s = await shop();
  const o = await s.complete(await s.place()); await s.gift(19);                                             // balance 25 = two rewards
  await s.mona('POST', `/loyalty/accounts/${(await s.account()).id}/verify`);
  const results = await Promise.all(Array.from({ length: 6 }, () => s.redeem(o.token)));
  assert.equal(results.filter((r) => r.statusCode === 201).length, 2); assert.equal(results.filter((r) => r.statusCode === 409).length, 4);
  const a = await s.account(); assert.equal(a.points_balance, 5);
  assert.equal((await s.db.query("SELECT count(*) AS n FROM loyalty_redemptions")).rows[0].n, 2);
  assert.equal((await s.ledger()).reduce((sum, r) => sum + r.points, 0), a.points_balance);                  // the ledger adds up to the balance
  await assert.rejects(s.db.query('UPDATE loyalty_accounts SET points_balance = -1 WHERE id = $1', [a.id]), /CHECK|constraint/i);   // and the database refuses a negative balance
});

test('staff hand over or cancel a reward once; a cancelled reward returns the points exactly once', async () => {
  const s = await shop();
  const o = await s.complete(await s.place()); await s.gift(14);
  const acc = await s.account(); await s.owner('POST', `/loyalty/accounts/${acc.id}/verify`);
  await s.redeem(o.token); await s.redeem(o.token);
  const pending = (await s.mona('GET', '/loyalty/redemptions')).body.redemptions;
  assert.equal(pending.length, 2); assert.ok(pending[0].verified && pending[0].phone === '+96171123456');
  assert.equal((await s.mona('POST', `/loyalty/redemptions/${pending[0].id}/cancel`)).statusCode, 200);
  assert.equal((await s.account()).points_balance, 10);                                                        // 20 - 10 - 10 + 10
  for (const again of ['cancel', 'fulfill']) { const r = await s.mona('POST', `/loyalty/redemptions/${pending[0].id}/${again}`); assert.equal(r.statusCode, 409); assert.equal(r.body.error, 'already_handled'); }
  assert.equal((await s.account()).points_balance, 10);                                                        // not refunded twice
  assert.equal((await s.mona('POST', `/loyalty/redemptions/${pending[1].id}/fulfill`)).statusCode, 200);
  assert.equal((await s.mona('POST', `/loyalty/redemptions/${pending[1].id}/cancel`)).statusCode, 409);        // a handed-over reward cannot be cancelled
  assert.equal((await s.account()).points_balance, 10);
  assert.equal((await s.mona('GET', '/loyalty/redemptions')).body.redemptions.length, 0);
  assert.equal((await s.ledger()).reduce((sum, r) => sum + r.points, 0), 10);
  assert.equal((await s.mona('POST', '/loyalty/redemptions/999/cancel')).statusCode, 404);
  assert.equal((await s.mona('POST', `/loyalty/redemptions/${pending[0].id}/explode`)).statusCode, 404);
});

// ------------------------------------------------------------------------ the dashboard
test('manual add / deduct needs a reason, records who did it, and can never make a balance negative', async () => {
  const s = await shop();
  await s.complete(await s.place()); const a = await s.account();
  assert.equal((await s.mona('POST', `/loyalty/accounts/${a.id}/adjust`, { points: 5, reason: '' })).statusCode, 400);                 // reason required
  assert.equal((await s.mona('POST', `/loyalty/accounts/${a.id}/adjust`, { points: 0, reason: 'nothing' })).statusCode, 400);
  assert.equal((await s.mona('POST', `/loyalty/accounts/${a.id}/adjust`, { points: 5, reason: 'Birthday gift' })).body.balance, 11);
  assert.equal((await s.owner('POST', `/loyalty/accounts/${a.id}/adjust`, { points: -3, reason: 'Wrong order credited' })).body.balance, 8);
  const tooMuch = await s.owner('POST', `/loyalty/accounts/${a.id}/adjust`, { points: -50, reason: 'Too much' });
  assert.equal(tooMuch.statusCode, 409); assert.equal((await s.account()).points_balance, 8);
  const detail = (await s.mona('GET', `/loyalty/accounts/${a.id}`)).body;
  assert.deepEqual(detail.history.map((h) => [h.type, h.points, h.reason, h.actor_name]), [['adjust', -3, 'Wrong order credited', 'Rita Owner'], ['adjust', 5, 'Birthday gift', 'Mona Manager'], ['earn', 6, '', '']]);
  assert.ok(detail.history[2].order_number === 1 && detail.history[0].at.date);
  assert.equal(detail.account.phone, '+96171123456');                                                         // the dashboard sees the full number
});

test('search by phone number (any format), create an empty account, and confirm the phone', async () => {
  const s = await shop();
  await s.complete(await s.place());
  for (const q of ['71123456', '+96171123456', '71 123 456']) assert.deepEqual((await s.mona('GET', `/loyalty/accounts?q=${encodeURIComponent(q)}`)).body.accounts.map((a) => a.phone), ['+96171123456']);
  assert.deepEqual((await s.mona('GET', '/loyalty/accounts?q=Sara')).body.accounts.map((a) => a.name), ['Sara Haddad']);
  assert.deepEqual((await s.mona('GET', '/loyalty/accounts?q=03999888')).body.accounts, []);
  const made = await s.mona('POST', '/loyalty/accounts', { phone: '03 999 888', name: 'Walk-in' });
  assert.equal(made.statusCode, 201); assert.equal((await s.account('+9613999888')).name, 'Walk-in');
  assert.equal((await s.mona('POST', '/loyalty/accounts', { phone: '123' })).statusCode, 400);
  const id = (await s.account('+9613999888')).id;
  await s.mona('POST', `/loyalty/accounts/${id}/verify`);
  const v = (await s.mona('GET', `/loyalty/accounts/${id}`)).body.account; assert.equal(v.verified, true);
  assert.equal((await s.mona('POST', '/loyalty/accounts/9999/verify')).statusCode, 404);
});

test('permissions: only a Super Admin edits the rules; managers manage customers; staff and visitors see nothing', async () => {
  const s = await shop(); await s.complete(await s.place()); const id = (await s.account()).id;
  assert.equal((await s.mona('PUT', '/settings/loyalty', { ...RULES, per_lbp: 1000 })).statusCode, 403);
  assert.equal((await s.ahmad('PUT', '/settings/loyalty', RULES)).statusCode, 403);
  for (const [m, url, body] of [['GET', '/loyalty/accounts?q=71123456'], ['GET', `/loyalty/accounts/${id}`], ['GET', '/loyalty/redemptions'], ['POST', `/loyalty/accounts/${id}/adjust`, { points: 5, reason: 'abc' }], ['POST', `/loyalty/accounts/${id}/verify`], ['POST', '/loyalty/accounts', { phone: '71123456' }]]) {
    assert.equal((await s.ahmad(m, url, body)).statusCode, 403, `staff ${m} ${url}`);
    assert.equal((await dispatch(s.adm, { method: m, url, body, headers: H })).statusCode, 401, `visitor ${m} ${url}`);
  }
  assert.equal((await s.owner('PUT', '/settings/loyalty', { ...RULES, per_lbp: 0 })).statusCode, 400);               // sensible limits on the rules
  assert.equal((await s.owner('PUT', '/settings/loyalty', { ...RULES, earn_points: 5000 })).statusCode, 400);
  assert.equal((await s.owner('PUT', '/settings/loyalty', { ...RULES, rewards: [{ id: 'bad id!', name_ar: 'x', name_en: 'x', points_cost: 1 }] })).statusCode, 400);
  const boot = (await s.ahmad('GET', '/bootstrap')).body; assert.equal(boot.settings, null);                          // staff never receive the program settings
  assert.equal((await s.mona('GET', '/bootstrap')).body.me.permissions.includes('loyalty.view'), true);
});

// ------------------------------------------------------------------------ the customer
test('the customer sees only their own points, with the phone masked, no staff names and no private reasons', async () => {
  const s = await shop();
  const mine = await s.complete(await s.place()); const other = await s.complete(await s.place({ phone: '03987654', name: 'Karim Nader' }));
  await s.owner('POST', `/loyalty/accounts/${(await s.account()).id}/adjust`, { points: 2, reason: 'internal: apology for a late order' });
  const r = await s.me(mine.token); assert.equal(r.statusCode, 200);
  assert.deepEqual([r.body.balance, r.body.lifetime, r.body.verified, r.body.rate], [8, 8, false, { earn_points: 1, per_lbp: 100000 }]);
  assert.deepEqual(r.body.rewards.map((x) => [x.id, x.points_cost, x.affordable]), [['free-coffee', 10, false]]);          // inactive rewards are hidden
  assert.deepEqual(r.body.history.map((h) => [h.type, h.points, h.order_number]), [['adjust', 2, null], ['earn', 6, 1]]);
  const raw = JSON.stringify(r.body);
  for (const secret of ['71123456', '+96171123456', 'Sara', 'Karim', '03987654', 'Rita', 'Owner', 'apology', 'internal', 'actor', 'reason', 'admin']) assert.ok(!raw.includes(secret), `leaked: ${secret}`);
  assert.match(r.body.phone_masked, /^\+961•+456$/);
  assert.equal((await s.me(other.token)).body.balance, 6);                                                                // each token shows its own customer
  assert.equal(r.headers['Cache-Control'], 'no-store');
});

test('the customer cannot add points, pick an account or look anyone up by phone', async () => {
  const s = await shop(); const mine = await s.complete(await s.place()); await s.complete(await s.place({ phone: '03987654' }));
  const forged = await dispatch(s.pub, { method: 'POST', url: '/loyalty/me', body: { token: mine.token, points: 9999, balance: 9999, phone: '+9613987654', account_id: 2 } });
  assert.equal(forged.body.balance, 6); assert.equal((await s.account()).points_balance, 6); assert.equal((await s.account('+9613987654')).points_balance, 6);
  for (const bad of [undefined, '', '1', 'a'.repeat(43), `${mine.token}x`, mine.token.slice(1), '+96171123456', '71123456']) {
    const r = await s.me(bad); assert.equal(r.statusCode, 404, String(bad)); assert.equal(JSON.stringify(r.body), JSON.stringify({ error: 'not_found' }));
  }
  const byPhone = await dispatch(s.pub, { method: 'POST', url: '/loyalty/redeem', body: { phone: '71123456', reward_id: 'free-coffee' } });
  assert.equal(byPhone.statusCode, 400); assert.equal(byPhone.body.errors.token, 'required');          // a phone number is never accepted as the key
  assert.equal((await dispatch(s.pub, { method: 'GET', url: '/loyalty/me' })).statusCode, 404);
});

test('the redeem and lookup endpoints are rate limited', async () => {
  const s = await shop(); const o = await s.complete(await s.place());
  const codes = []; for (let i = 0; i < 12; i++) codes.push((await s.redeem(o.token)).statusCode);
  assert.ok(codes.includes(429), codes.join());
});

test('the customer menu knows whether to show the "My points" button', async () => {
  const s = await shop();
  assert.equal((await dispatch(s.pub, { method: 'GET', url: '/store' })).body.loyalty.enabled, true);
  await s.owner('PUT', '/settings/loyalty', { ...RULES, enabled: false });
  assert.equal((await dispatch(s.pub, { method: 'GET', url: '/store' })).body.loyalty.enabled, false);
});

test('the ledger always adds up to the balances', async () => {
  const s = await shop();
  const a = await s.complete(await s.place()); await s.complete(await s.place({ phone: '03987654' })); await s.gift(30);
  await s.mona('POST', `/loyalty/accounts/${(await s.account()).id}/verify`);
  await s.redeem(a.token); await s.redeem(a.token);
  const pending = (await s.mona('GET', '/loyalty/redemptions')).body.redemptions; await s.mona('POST', `/loyalty/redemptions/${pending[0].id}/cancel`);
  for (const acc of (await s.db.query('SELECT id, points_balance FROM loyalty_accounts')).rows) {
    const sum = (await s.db.query('SELECT COALESCE(SUM(points), 0) AS n FROM loyalty_transactions WHERE account_id = $1', [acc.id])).rows[0].n;
    assert.equal(Number(sum), acc.points_balance);
  }
});

// ------------------------------------------------------------------------ before migration 008
test('before migration 008 nothing changes: orders complete normally and the loyalty endpoints are off', async () => {
  const s = await shop({ legacy: true });
  const o = await s.place();
  assert.equal(await s.setStatus(o.id, 'completed'), 200);
  assert.equal((await s.db.query("SELECT status FROM orders WHERE id = $1", [o.id])).rows[0].status, 'completed');
  assert.equal((await s.me(o.token)).statusCode, 404);
  assert.equal((await s.mona('GET', '/loyalty/accounts?q=71123456')).statusCode, 503);
  assert.equal((await dispatch(s.pub, { method: 'GET', url: '/store' })).body.loyalty.enabled, false);
  assert.equal((await s.mona('GET', '/bootstrap')).body.features.loyalty, false);
});
