'use strict';
// The customer's "My points" page (public/js/loyalty.js), in a fake browser, talking to the real public API.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const path = require('path');
const origResolve = Module._resolveFilename;
Module._resolveFilename = function resolve(request, ...rest) {
  return request === 'express' ? path.join(__dirname, 'helpers', 'mock-express.js') : origResolve.call(this, request, ...rest);
};
const { dispatch } = require('./helpers/mock-express');
const { freshDb, setSetting } = require('./helpers/fixtures');
const orders = require('../server/lib/orders');
const { loadAll } = require('../server/lib/settings');
const { createPublicRouter } = require('../server/lib/publicRouter');
const { installDom, all, byClass, byTag, withText, flush, type } = require('./helpers/fake-dom');

const RULES = { enabled: true, earn_points: 1, per_lbp: 100000, require_verified_phone: true, rewards: [{ id: 'free-coffee', name_ar: 'قهوة مجانية', name_en: 'Free coffee', points_cost: 10, active: true }] };
let run = 0;
const owner = { id: 1, name: 'Owner', role: 'super_admin' };

async function boot({ rules = RULES, withToken = true, points = 6, verified = false, noOrder = false } = {}) {
  const db = await freshDb();
  await db.query("INSERT INTO admins (email, password_hash, full_name, role) VALUES ('o@m.cafe', 'x', 'Owner', 'super_admin')");
  await setSetting(db, 'loyalty', rules);
  const pub = createPublicRouter({ db, config: {} });
  const mango = (await db.query("SELECT p.id, s.id AS sid FROM products p JOIN product_sizes s ON s.product_id=p.id WHERE p.name_en='Mango' AND s.name_en='Large'")).rows[0];
  const placed = await orders.createOrder(db, await loadAll(db), { customer_name: 'Sara Haddad', phone: '71123456', fulfillment: 'pickup', items: [{ product_id: mango.id, size_id: mango.sid, quantity: 2 }] }, new Date('2026-11-04T11:45:00Z'), { tracking: true, baseUrl: 'https://moon.test' });
  const token = (await db.query('SELECT tracking_token FROM orders')).rows[0].tracking_token;
  await orders.updateOrderStatus(db, placed.internal_id, 'completed', '', owner, { loyalty: true });          // 6 points
  const account = (await db.query('SELECT * FROM loyalty_accounts')).rows[0];
  if (points > 6) await db.query('UPDATE loyalty_accounts SET points_balance = $1 WHERE id = $2', [points, account.id]);
  if (verified) await db.query("UPDATE loyalty_accounts SET phone_verified_at = '2026-11-05T10:00:00.000Z' WHERE id = $1", [account.id]);
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    const res = await dispatch(pub, { method: opts.method || 'GET', url: url.replace(/^\/api/, ''), body: opts.body ? JSON.parse(opts.body) : undefined });
    calls.push({ method: opts.method || 'GET', url, status: res.statusCode, body: res.body });
    return { ok: res.statusCode < 400, status: res.statusCode, json: async () => JSON.parse(JSON.stringify(res.body === undefined ? null : res.body)) };
  };
  const storage = withToken ? { mc_order_token: token } : {};
  const dom = installDom({ fetchImpl, path: '/loyalty', storage });
  const page = await import(`../public/js/loyalty.js?run=${++run}`);
  await page.ready;
  return { db, dom, root: dom.root, page, token, calls, account };
}
const byId = (root, id) => all(root, (n) => n.attrs && n.attrs.get('id') === id)[0];
const btn = (root, text) => withText(root, text, 'button')[0];
const until = async (fn, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return; await flush(15); } assert.fail(`timed out: ${fn}`); };

test('"My points" shows the balance, the rule, rewards that are not affordable yet, the history - and no private data', async () => {
  const { root, dom } = await boot();
  assert.equal(byId(root, 'loy-balance').textContent, '6');
  assert.ok(byId(root, 'loy-rate').textContent.includes('100,000') && byId(root, 'loy-rate').textContent.includes('1 نقطة'));
  assert.ok(byId(root, 'loy-verified').textContent.includes('غير مؤكد'));
  const reward = byClass(root, 'loy-reward')[0];
  assert.ok(reward.textContent.includes('قهوة مجانية') && reward.textContent.includes('10 نقطة') && reward.textContent.includes('ينقصك 4 نقطة'));
  assert.equal(withText(reward, 'استبدال', 'button')[0].disabled, true);
  const history = byId(root, 'loy-history'); assert.ok(history.textContent.includes('نقاط من الطلب #1') && history.textContent.includes('+6'));
  assert.equal(dom.doc.documentElement.dir, 'rtl');
  for (const secret of ['71123456', '+96171123456', 'Sara', 'Owner']) assert.ok(!root.textContent.includes(secret), `shown: ${secret}`);
  assert.ok(byClass(root, 'loy-note').some((n) => /\+961•+456/.test(n.textContent)));
});

test('redeeming: choose, confirm, get a code; the balance drops by the reward cost set on the server', async () => {
  const { root, calls } = await boot({ points: 25, verified: true });
  assert.ok(byId(root, 'loy-verified').textContent.includes('مؤكد ✓'));
  const redeem = () => withText(byClass(root, 'loy-reward')[0], 'استبدال', 'button')[0];
  assert.equal(redeem().disabled, false);
  redeem().click();                                                                                   // first tap only asks to confirm
  assert.equal(calls.filter((c) => c.url.includes('/loyalty/redeem')).length, 0);
  btn(root, 'تأكيد الاستبدال').click();
  await until(() => byId(root, 'loy-code'));
  assert.match(byId(root, 'loy-code').textContent, /MC-[0-9A-F]{10}/);
  assert.equal(byId(root, 'loy-balance').textContent, '15');
  const sent = calls.find((c) => c.url.includes('/loyalty/redeem')); assert.deepEqual(Object.keys(JSON.parse(JSON.stringify(sent.body))).length > 0, true);
  assert.ok(byId(root, 'loy-redemptions').textContent.includes('بانتظار التسليم'));
  assert.ok(byId(root, 'loy-history').textContent.includes('استبدال: قهوة مجانية') && byId(root, 'loy-history').textContent.includes('-10'));
});

test('an unconfirmed phone number is told clearly why it cannot redeem; not enough points is refused', async () => {
  const { root } = await boot({ points: 25, verified: false });
  withText(byClass(root, 'loy-reward')[0], 'استبدال', 'button')[0].click(); btn(root, 'تأكيد الاستبدال').click();
  await until(() => byId(root, 'loy-error'));
  assert.ok(byId(root, 'loy-error').textContent.includes('رقمك غير مؤكد'));
  assert.equal(byId(root, 'loy-balance').textContent, '25');                                          // nothing was taken
  assert.equal(byId(root, 'loy-code'), undefined);
});

test('without a saved order the page asks for the tracking link; a bad link is refused, a good one opens the points', async () => {
  const { root, token, dom } = await boot({ withToken: false });
  assert.ok(byId(root, 'loy-paste')); assert.equal(byId(root, 'loy-balance'), undefined);
  const box = byId(root, 'loy-link');
  type(box, 'https://moon.test/track/not-a-valid-key'); btn(root, 'عرض نقاطي').click(); await flush(20);
  assert.ok(root.textContent.includes('الرابط غير صحيح'));
  type(byId(root, 'loy-link'), `https://moon.test/track/${'A'.repeat(43)}`); btn(root, 'عرض نقاطي').click();
  await until(() => root.textContent.includes('الرابط غير صحيح') && byId(root, 'loy-paste'));            // a well-formed key that belongs to no order
  type(byId(root, 'loy-link'), `https://moon.test/track/${token}`); btn(root, 'عرض نقاطي').click();
  await until(() => byId(root, 'loy-balance'));
  assert.equal(byId(root, 'loy-balance').textContent, '6'); assert.equal(dom.win.localStorage.getItem('mc_order_token'), token);
});

test('the page switches to English and shows a message when the program is off', async () => {
  const on = await boot();
  withText(on.root, 'English', 'button')[0].click();
  assert.ok(on.root.textContent.includes('Loyalty points') && on.root.textContent.includes('Your balance') && on.root.textContent.includes('Free coffee'));
  assert.equal(on.dom.doc.documentElement.dir, 'ltr');
  const off = await boot({ rules: { ...RULES, enabled: false } });
  assert.ok(byId(off.root, 'loy-off')); assert.equal(byId(off.root, 'loy-balance'), undefined);
});
