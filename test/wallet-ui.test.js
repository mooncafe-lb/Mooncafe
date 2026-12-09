'use strict';
// The Google Wallet button on "My points" and on the tracking page, and the view-only page opened from the card
// (real page code in a fake browser, real routers, SIMULATED Google).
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
const { goodEnv, fakeGoogle } = require('./helpers/fake-google');
const orders = require('../server/lib/orders');
const { loadAll } = require('../server/lib/settings');
const { createPublicRouter } = require('../server/lib/publicRouter');
const { createWallet } = require('../server/lib/wallet/service');
const { installDom, all, byClass, byTag, withText, flush } = require('./helpers/fake-dom');

const RULES = { enabled: true, earn_points: 1, per_lbp: 100000, require_verified_phone: true, rewards: [{ id: 'free-coffee', name_ar: 'قهوة مجانية', name_en: 'Free coffee', points_cost: 10, active: true }] };
const WALLET = { google_enabled: true, program_name_en: 'Moon Cafe Rewards', program_name_ar: 'نقاط مون كافيه', background_color: '#FFC000', logo_image_id: null, site_url: 'https://mooncafe-mdce.onrender.com', latitude: 33.622093, longitude: 35.410256, nearby_enabled: true, show_name: true };
const owner = { id: 1, name: 'Owner', role: 'super_admin' };
const byId = (root, id) => all(root, (n) => n.attrs && n.attrs.get('id') === id)[0];
const until = async (fn, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return; await flush(15); } assert.fail(`timed out: ${fn}`); };
let run = 0;

async function boot({ page = 'loyalty', env = goodEnv, wallet = WALLET, complete = true, hash = '', storeToken = true, storeKey = '' } = {}) {
  const db = await freshDb();
  await db.query("INSERT INTO admins (email, password_hash, full_name, role) VALUES ('o@m.cafe','x','Owner','super_admin')");
  await setSetting(db, 'loyalty', RULES); await setSetting(db, 'wallet', wallet);
  const google = fakeGoogle(); const config = { sessionSecret: 's'.repeat(40) };
  const svc = createWallet({ db, config, env, fetchImpl: google.fetch });
  const pub = createPublicRouter({ db, config, wallet: svc });
  const mango = (await db.query("SELECT p.id, s.id AS sid FROM products p JOIN product_sizes s ON s.product_id=p.id WHERE p.name_en='Mango' AND s.name_en='Large'")).rows[0];
  const placed = await orders.createOrder(db, await loadAll(db), { customer_name: 'Sara Haddad', phone: '71123456', fulfillment: 'pickup', items: [{ product_id: mango.id, size_id: mango.sid, quantity: 2 }] }, new Date('2026-11-04T11:45:00Z'), { tracking: true, baseUrl: 'https://x.test' });
  const token = (await db.query('SELECT tracking_token FROM orders')).rows[0].tracking_token;
  if (complete) await orders.updateOrderStatus(db, placed.internal_id, 'completed', '', owner, { loyalty: true });          // 6 points
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    const res = await dispatch(pub, { method: opts.method || 'GET', url: url.replace(/^\/api/, ''), body: opts.body ? JSON.parse(opts.body) : undefined });
    calls.push({ method: opts.method || 'GET', url, status: res.statusCode, body: opts.body ? JSON.parse(opts.body) : undefined });
    return { ok: res.statusCode < 400, status: res.statusCode, json: async () => JSON.parse(JSON.stringify(res.body === undefined ? null : res.body)) };
  };
  const storage = {}; if (storeToken) storage.mc_order_token = token; if (storeKey) storage.mc_wallet_key = storeKey;
  const dom = installDom({ fetchImpl, path: page === 'loyalty' ? '/loyalty' : `/track/${token}`, storage, hash });
  const mod = await import(`../public/js/${page === 'loyalty' ? 'loyalty' : 'track'}.js?run=${++run}`);
  await mod.ready;
  return { db, dom, root: dom.root, token, calls, google, svc };
}

test('"My points" shows the Add to Google Wallet button; tapping it creates the card and opens Google\'s save page', async () => {
  const { root, dom, calls, google, token } = await boot();
  const btn = byId(root, 'wallet-google'); assert.ok(btn); assert.equal(btn.getAttribute('aria-label'), 'Add to Google Wallet');
  assert.ok(root.textContent.includes('تتحدّث') === false && byId(root, 'wallet-box').textContent.includes('ويتحدّث رصيدها تلقائياً'));     // explains the automatic update and that Nearby is up to Google
  assert.ok(byId(root, 'wallet-box').textContent.includes('الإشعارات والموقع الدقيق'));
  const img = byTag(btn, 'img')[0]; assert.equal(img.getAttribute('src'), '/assets/wallet/add-to-google-wallet.svg');
  btn.click(); await until(() => /pay\.google\.com/.test(dom.win.location.href));
  const sent = calls.find((c) => c.url === '/api/wallet/google'); assert.deepEqual([sent.method, sent.status, sent.body], ['POST', 201, { token }]);
  assert.match(dom.win.location.href, /^https:\/\/pay\.google\.com\/gp\/v\/save\/[\w-]+\.[\w-]+\.[\w-]+$/);
  assert.equal(google.objects.size, 1); assert.equal(google.object().loyaltyPoints.balance.int, 6);
});

test('until the official Google picture is installed, the button falls back to a plain text button', async () => {
  const { root } = await boot();
  const btn = byId(root, 'wallet-google'); const img = byTag(btn, 'img')[0];
  img.dispatchEvent({ type: 'error', target: img });
  assert.ok(btn.classList.contains('wallet-fallback')); assert.ok(btn.textContent.includes('Add to Google Wallet'));
});

test('the button is hidden unless Google Wallet is really available (credentials, switch, programme)', async () => {
  for (const [name, opts] of [['no credentials', { env: {} }], ['switched off', { wallet: { ...WALLET, google_enabled: false } }]]) {
    const { root } = await boot(opts); assert.equal(byId(root, 'wallet-google'), undefined, name); assert.ok(byId(root, 'loy-balance'), name);
  }
});

test('a Google failure shows a friendly message on the page', async () => {
  const { root, google } = await boot(); google.mode.fail = 500;
  byId(root, 'wallet-google').click(); await until(() => byId(root, 'loy-error'));
  assert.ok(byId(root, 'loy-error').textContent.includes('تعذّر إنشاء البطاقة'));
});

test('opened from the card (#w=key): view only - points are shown, nothing can be redeemed, no wallet button, the key leaves the address bar', async () => {
  const first = await boot(); first.root; await first.svc.saveLink(first.token);
  const key = /#w=(.+)$/.exec(first.google.object().linksModuleData.uris[0].uri)[1];
  // a phone that never placed an order, opened from the Wallet card
  const db = first.db;
  const google = first.google; const pub = createPublicRouter({ db, config: { sessionSecret: 's'.repeat(40) }, wallet: first.svc });
  const fetchImpl = async (url, opts = {}) => { const r = await dispatch(pub, { method: opts.method || 'GET', url: url.replace(/^\/api/, ''), body: opts.body ? JSON.parse(opts.body) : undefined }); return { ok: r.statusCode < 400, status: r.statusCode, json: async () => JSON.parse(JSON.stringify(r.body === undefined ? null : r.body)) }; };
  const dom = installDom({ fetchImpl, path: '/loyalty', storage: {}, hash: `#w=${key}` });
  const page = await import(`../public/js/loyalty.js?run=${++run}`); await page.ready;
  assert.equal(byId(dom.root, 'loy-balance').textContent, '6'); assert.ok(byId(dom.root, 'loy-view-only'));
  assert.equal(withText(dom.root, 'استبدال', 'button').length, 0); assert.equal(byId(dom.root, 'wallet-google'), undefined);
  assert.equal(dom.win.location.hash, ''); assert.equal(dom.win.localStorage.getItem('mc_wallet_key'), key);
  for (const s of ['71123456', '+96171123456', 'Sara', 'Haddad']) assert.ok(!dom.root.textContent.includes(s), `shown: ${s}`);
  assert.ok(google.object());
});

test('with an order key on the same phone, the page is fully usable even if opened from the card', async () => {
  const w = await boot({ hash: '#w=abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuvwxyz012345' });          // an unknown card key, but the order key wins
  assert.ok(byId(w.root, 'loy-balance')); assert.equal(byId(w.root, 'loy-view-only'), undefined); assert.ok(byId(w.root, 'wallet-google'));
});

test('the tracking page offers the button only after delivery (when the points are real)', async () => {
  const done = await boot({ page: 'track' });
  assert.ok(byId(done.root, 'wallet-google')); assert.ok(byId(done.root, 'feedback'));
  byId(done.root, 'wallet-google').click(); await until(() => /pay\.google\.com/.test(done.dom.win.location.href));
  assert.equal(done.google.objects.size, 1);
  const early = await boot({ page: 'track', complete: false });
  assert.equal(byId(early.root, 'wallet-google'), undefined); assert.equal(byId(early.root, 'feedback'), undefined);
});
