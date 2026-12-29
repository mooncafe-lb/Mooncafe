'use strict';
// A throw-away shop for the marketing tests: real routers, real services, SQLite built from the real migrations, an injectable clock.
const Module = require('module');
const path = require('path');
const origResolve = Module._resolveFilename;
Module._resolveFilename = function resolve(request, ...rest) {
  return request === 'express' ? path.join(__dirname, 'mock-express.js') : origResolve.call(this, request, ...rest);
};
const { dispatch } = require('./mock-express');
const { freshDb, seedMenu, setSetting } = require('./fixtures');
const { createTestDb } = require('./db');
const auth = require('../../server/lib/auth');
const users = require('../../server/lib/users');
const orders = require('../../server/lib/orders');
const { loadAll } = require('../../server/lib/settings');
const { createAdminRouter } = require('../../server/lib/adminRouter');
const { createPublicRouter } = require('../../server/lib/publicRouter');
const { createMarketing } = require('../../server/lib/marketing');

const PW = 'correct horse battery';
const H = { 'x-requested-with': 'mc-admin' };
const DAY = 86400000;
const NOW = new Date('2026-12-10T10:00:00Z');                       // 12:00 in Beirut, inside the default sending window
const OWNER = { id: 1, name: 'Rita Owner', role: 'super_admin' };

async function world({ migrations, now = NOW } = {}) {
  let db;
  if (migrations) {
    db = createTestDb({ migrations }); await seedMenu(db);
    await setSetting(db, 'store_status', { mode: 'force_open', timezone: 'Asia/Beirut' }); await setSetting(db, 'whatsapp', { number: '+96178964984', enabled: true, message_template: '' });
    await setSetting(db, 'delivery', { delivery_enabled: true, pickup_enabled: true, delivery_fee_lbp: 50000, min_order_lbp: 0 });
  } else db = await freshDb();
  const config = { sessionSecret: 's'.repeat(40), setupToken: 'setup-token-123', isProd: false };
  await auth.setupFirstAdmin(db, config, { token: 'setup-token-123', email: 'owner@moon.cafe', full_name: 'Rita Owner', password: PW });
  const boss = auth.publicAdmin((await db.query('SELECT id, email, username, full_name, role FROM admins WHERE id = 1')).rows[0]);
  await users.createUser(db, boss, { full_name: 'Mona Manager', username: 'mona', role: 'manager', password: PW });
  await users.createUser(db, boss, { full_name: 'Ahmad Khalil', username: 'ahmad', role: 'staff', password: PW });
  const clock = { t: now };
  const svc = createMarketing({ db, clock: () => clock.t });
  const adm = createAdminRouter({ db, config, marketing: svc }); const pub = createPublicRouter({ db, config });
  const as = async (login) => {
    const r = await dispatch(adm, { method: 'POST', url: '/login', headers: H, body: { login, password: PW } });
    const cookies = { mc_session: r.cookiesSet.mc_session.value };
    return (method, url, body) => dispatch(adm, { method, url, body, headers: H, cookies });
  };
  const owner = await as('owner@moon.cafe'); const mona = await as('mona'); const ahmad = await as('ahmad');
  const mango = (await db.query("SELECT p.id, s.id AS sid FROM products p JOIN product_sizes s ON s.product_id=p.id WHERE p.name_en='Mango' AND s.name_en='Large'")).rows[0];
  const MANAGER = { id: 2, name: 'Mona Manager', role: 'manager' }; const STAFF = { id: 3, name: 'Ahmad Khalil', role: 'staff' };
  // place an order for `phone` `daysAgo` days before the clock; status: completed | cancelled | pending
  const order = async ({ phone, name = 'Customer', daysAgo = 0, status = 'completed', fulfillment = 'pickup', quantity = 1 }) => {
    const at = new Date(clock.t.getTime() - daysAgo * DAY);
    const r = await orders.createOrder(db, await loadAll(db), { customer_name: name, phone, fulfillment, address: fulfillment === 'delivery' ? 'Sibline road, Wadi El Zayneh' : '', items: [{ product_id: mango.id, size_id: mango.sid, quantity }] }, at, { tracking: true, baseUrl: 'https://moon.test' });
    if (status !== 'pending') await orders.updateOrderStatus(db, r.internal_id, status, '', OWNER);
    return r.internal_id;
  };
  const loyaltyAccount = async (phone, points, name = '') => { await db.query('INSERT INTO loyalty_accounts (phone, name, points_balance, lifetime_points) VALUES ($1,$2,$3,$3)', [phone, name, points]); };
  const optIn = (phone, evidence = 'Customer wrote "اشتراك" from this number on 2026-12-01 18:20') => svc.recordConsent({ phone, action: 'opt_in', source: 'whatsapp_message', evidence }, OWNER);
  const optOut = (phone) => svc.recordConsent({ phone, action: 'opt_out', source: 'whatsapp_message', evidence: 'Customer wrote "إيقاف" from this number' }, OWNER);
  return { db, config, clock, svc, adm, pub, as, owner, mona, ahmad, order, loyaltyAccount, optIn, optOut, OWNER, MANAGER, STAFF };
}
module.exports = { world, dispatch, NOW, DAY, OWNER, H, PW };
