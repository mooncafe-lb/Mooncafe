'use strict';
// Google Wallet integration against a SIMULATED Google API (no network): card creation, privacy, automatic balance updates,
// retries, the view-only key, dashboard controls and secret handling.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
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
const { createWallet } = require('../server/lib/wallet/service');
const { startWalletWorker } = require('../server/lib/wallet/worker');
const { loadCredentials } = require('../server/lib/wallet/config');

const ISSUER = require('./helpers/fake-google').ISSUER;
const SITE = 'https://mooncafe-mdce.onrender.com';
const PW = 'correct horse battery';
const H = { 'x-requested-with': 'mc-admin' };
const RULES = { enabled: true, earn_points: 1, per_lbp: 100000, require_verified_phone: true, rewards: [{ id: 'free-coffee', name_ar: 'قهوة مجانية', name_en: 'Free coffee', points_cost: 10, active: true }, { id: 'free-smoothie', name_ar: 'سموذي مجاني', name_en: 'Free smoothie', points_cost: 25, active: true }] };
const WALLET_ON = { google_enabled: true, program_name_en: 'Moon Cafe Rewards', program_name_ar: 'نقاط مون كافيه', background_color: '#FFC000', logo_image_id: null, site_url: SITE, latitude: 33.622093, longitude: 35.410256, nearby_enabled: true, show_name: true };

const { SA_EMAIL, testPrivatePem, testPublicKey, saJson, goodEnv, fakeGoogle } = require('./helpers/fake-google');

async function world({ legacy = false, env = goodEnv, wallet = WALLET_ON, rules = RULES, config: extra = {} } = {}) {
  let db;
  if (legacy) {
    db = createTestDb({ migrations: ['001_init.sql', '002_menu_structure.sql', '004_admin_security.sql', '005_staff_and_order_tracking.sql', '006_order_tracking.sql', '007_password_reset_and_order_time.sql', '008_loyalty.sql'] });
    await seedMenu(db); await setSetting(db, 'store_status', { mode: 'force_open', timezone: 'Asia/Beirut' }); await setSetting(db, 'whatsapp', { number: '+96178964984', enabled: true, message_template: '' });
    await setSetting(db, 'delivery', { delivery_enabled: true, pickup_enabled: true, delivery_fee_lbp: 50000, min_order_lbp: 0 });
  } else db = await freshDb();
  const config = { sessionSecret: 's'.repeat(40), setupToken: 'setup-token-123', isProd: false, ...extra };
  await auth.setupFirstAdmin(db, config, { token: 'setup-token-123', email: 'owner@moon.cafe', full_name: 'Rita Owner', password: PW });
  const boss = auth.publicAdmin((await db.query('SELECT id, email, username, full_name, role FROM admins WHERE id = 1')).rows[0]);
  await users.createUser(db, boss, { full_name: 'Mona Manager', username: 'mona', role: 'manager', password: PW });
  await users.createUser(db, boss, { full_name: 'Ahmad Khalil', username: 'ahmad', role: 'staff', password: PW });
  await setSetting(db, 'loyalty', rules); await setSetting(db, 'wallet', wallet);
  const google = fakeGoogle(); const clock = { t: new Date('2026-12-10T10:00:00Z') };
  const svc = createWallet({ db, config, env, fetchImpl: google.fetch, clock: () => clock.t });
  const worker = startWalletWorker({ db, config, wallet: svc, intervalMs: 1e9 });
  const adm = createAdminRouter({ db, config, wallet: svc }); const pub = createPublicRouter({ db, config, wallet: svc });
  const as = async (login) => {
    const r = await dispatch(adm, { method: 'POST', url: '/login', headers: H, body: { login, password: PW } });
    const cookies = { mc_session: r.cookiesSet.mc_session.value };
    return (method, url, body) => dispatch(adm, { method, url, body, headers: H, cookies });
  };
  const owner = await as('owner@moon.cafe'); const mona = await as('mona'); const ahmad = await as('ahmad');
  const mango = (await db.query("SELECT p.id, s.id AS sid FROM products p JOIN product_sizes s ON s.product_id=p.id WHERE p.name_en='Mango' AND s.name_en='Large'")).rows[0];
  const place = async ({ phone = '71123456', name = 'Sara Haddad', quantity = 2 } = {}) => {
    const r = await orders.createOrder(db, await loadAll(db), { customer_name: name, phone, fulfillment: 'pickup', items: [{ product_id: mango.id, size_id: mango.sid, quantity }] }, new Date(), { tracking: true, baseUrl: SITE });
    return { id: r.internal_id, token: (await db.query('SELECT tracking_token FROM orders WHERE id = $1', [r.internal_id])).rows[0].tracking_token };
  };
  const complete = async (o) => { assert.equal((await owner('PUT', `/orders/${o.id}/status`, { status: 'completed' })).statusCode, 200); return o; };
  const link = (token) => dispatch(pub, { method: 'POST', url: '/wallet/google', body: { token } });
  const account = async (phone = '+96171123456') => (await db.query('SELECT * FROM loyalty_accounts WHERE phone = $1', [phone])).rows[0];
  const pass = async () => (await db.query('SELECT * FROM wallet_passes ORDER BY id')).rows;
  return { db, config, google, clock, svc, worker, adm, pub, owner, mona, ahmad, place, complete, link, account, pass };
}
const cleanup = (w) => w.worker.stop();
const decodeJwt = (jwt) => { const [h, p, s] = jwt.split('.'); return { header: JSON.parse(Buffer.from(h, 'base64url')), payload: JSON.parse(Buffer.from(p, 'base64url')), signature: Buffer.from(s, 'base64url'), signed: Buffer.from(`${h}.${p}`) }; };

// ------------------------------------------------------------------------------------------- credentials
test('credentials come from environment variables only; a broken setup is explained without leaking anything', () => {
  assert.equal(loadCredentials(goodEnv).configured, true);
  assert.equal(loadCredentials({ ...goodEnv, GOOGLE_WALLET_SERVICE_ACCOUNT_JSON: undefined, GOOGLE_WALLET_SERVICE_ACCOUNT_JSON_B64: Buffer.from(saJson).toString('base64') }).configured, true);
  const cases = [[{}, 'missing_issuer_id'], [{ GOOGLE_WALLET_ISSUER_ID: 'abc' }, 'issuer_id_invalid'], [{ GOOGLE_WALLET_ISSUER_ID: ISSUER }, 'missing_service_account'],
    [{ ...goodEnv, GOOGLE_WALLET_SERVICE_ACCOUNT_JSON: 'not json {' }, 'service_account_not_json'], [{ ...goodEnv, GOOGLE_WALLET_SERVICE_ACCOUNT_JSON: '{"client_email":"x"}' }, 'service_account_incomplete'],
    [{ ...goodEnv, GOOGLE_WALLET_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: SA_EMAIL, private_key: 'nonsense' }) }, 'service_account_key_invalid'], [{ ...goodEnv, GOOGLE_WALLET_CLASS_SUFFIX: 'bad suffix!' }, 'class_suffix_invalid']];
  for (const [env, problem] of cases) { const c = loadCredentials(env); assert.equal(c.configured, false); assert.equal(c.problem, problem); assert.ok(!JSON.stringify(c).includes('PRIVATE KEY')); }
  const { publicSummary } = require('../server/lib/wallet/config');
  const summary = JSON.stringify(publicSummary(loadCredentials(goodEnv)));
  assert.ok(summary.includes(SA_EMAIL) && !summary.includes('PRIVATE KEY') && !summary.includes(testPrivatePem.slice(40, 80)));
  assert.equal(loadCredentials(goodEnv).classId, `${ISSUER}.mooncafe_loyalty`);
});

// ------------------------------------------------------------------------------------------- issuing a card
test('"Add to Google Wallet": the owner of an order gets a signed link; Google receives the class and the card', async (t) => {
  const w = await world(); t.after(() => cleanup(w));
  const o = await w.complete(await w.place());                                                  // 6 points
  const r = await w.link(o.token);
  assert.equal(r.statusCode, 201); assert.deepEqual(Object.keys(r.body), ['url']); assert.equal(r.headers['Cache-Control'], 'no-store');
  assert.match(r.body.url, /^https:\/\/pay\.google\.com\/gp\/v\/save\/[\w-]+\.[\w-]+\.[\w-]+$/);
  // the link is a JWT signed with the service account key and only NAMES the card (short link)
  const jwt = decodeJwt(r.body.url.split('/save/')[1]); const p = jwt.payload;
  assert.deepEqual(jwt.header, { alg: 'RS256', typ: 'JWT' });
  assert.equal(crypto.verify('RSA-SHA256', jwt.signed, testPublicKey, jwt.signature), true);
  assert.deepEqual([p.iss, p.aud, p.typ, p.origins], [SA_EMAIL, 'google', 'savetowallet', [SITE]]);
  const [row] = await w.pass();
  assert.deepEqual(p.payload, { loyaltyObjects: [{ id: `${ISSUER}.${row.object_suffix}` }] });
  // the class: Moon Cafe identity, colour, logo, Nearby Passes location
  const cls = w.google.classes.get(`${ISSUER}.mooncafe_loyalty`);
  assert.equal(cls.programName, 'Moon Cafe Rewards'); assert.equal(cls.localizedProgramName.translatedValues[0].value, 'نقاط مون كافيه'); assert.equal(cls.issuerName, 'Moon Cafe');
  assert.equal(cls.hexBackgroundColor, '#FFC000'); assert.equal(cls.countryCode, 'LB'); assert.equal(cls.programLogo.sourceUri.uri, `${SITE}/assets/icon-512.png`);
  assert.deepEqual(cls.merchantLocations, [{ latitude: 33.622093, longitude: 35.410256 }]);
  assert.equal(cls.homepageUri.uri, `${SITE}/loyalty`);
  // the card: member number, first name, points, next reward, QR, link to My points
  const obj = w.google.object();
  assert.equal(obj.id, `${ISSUER}.${row.object_suffix}`); assert.equal(obj.classId, cls.id); assert.equal(obj.state, 'ACTIVE');
  assert.deepEqual([obj.accountId, obj.accountName, obj.loyaltyPoints.balance.int], [`MC-${String((await w.account()).id).padStart(6, '0')}`, 'Sara', 6]);
  assert.equal(obj.textModulesData[0].body, '4 more points for: Free coffee'); assert.equal(obj.textModulesData[0].localizedBody.translatedValues[0].value, 'باقي 4 نقطة لتحصل على: قهوة مجانية');
  assert.deepEqual([obj.barcode.type, obj.barcode.value, obj.barcode.alternateText], ['QR_CODE', row.barcode_value, obj.accountId]);
  assert.match(obj.linksModuleData.uris[0].uri, new RegExp(`^${SITE}/loyalty#w=${row.object_suffix}\\.[\\w-]{32}$`));
  assert.equal(row.dirty === false || row.dirty === 0, true);
  // every call to Google carried the access token obtained with the service account
  assert.ok(w.google.calls.filter((c) => c.host !== 'oauth2.googleapis.com').every((c) => c.auth === 'Bearer test-access-token'));
  // a second tap reuses the same card (no new card, no second class)
  const again = await w.link(o.token); assert.equal(again.statusCode, 201);
  assert.equal(w.google.objects.size, 1); assert.equal((await w.pass()).length, 1);
  assert.equal(w.google.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/loyaltyClass')).length, 1);
});

test('a customer with no points yet can still get a card (it shows 0 and the first reward to aim for)', async (t) => {
  const w = await world(); t.after(() => cleanup(w));
  const o = await w.place();                                                                      // not completed: no account exists yet
  assert.equal(await w.account(), undefined);
  assert.equal((await w.link(o.token)).statusCode, 201);
  assert.equal((await w.account()).points_balance, 0); assert.equal(w.google.object().loyaltyPoints.balance.int, 0);
  assert.equal(w.google.object().textModulesData[0].body, '10 more points for: Free coffee');
});

test('the card and the link never contain the phone number or other personal data; the QR is random and unique', async (t) => {
  const w = await world(); t.after(() => cleanup(w));
  const a = await w.complete(await w.place({ phone: '71123456', name: 'Sara Haddad' })); const b = await w.complete(await w.place({ phone: '03987654', name: 'Karim Nader' }));
  const la = (await w.link(a.token)).body.url; await w.link(b.token);
  const everything = JSON.stringify([w.google.calls.filter((c) => c.host !== 'oauth2.googleapis.com').map((c) => c.body), decodeJwt(la.split('/save/')[1]).payload, [...w.google.objects.values()]]);
  for (const secret of ['71123456', '3987654', '+961', 'Haddad', 'Nader', a.token, b.token, 'private_key']) assert.ok(!everything.includes(secret), `leaked: ${secret}`);
  const rows = await w.pass(); assert.equal(rows.length, 2);
  assert.notEqual(rows[0].barcode_value, rows[1].barcode_value); assert.match(rows[0].barcode_value, /^[\w-]{24}$/); assert.ok(!rows[0].barcode_value.includes(rows[0].member_code));
  assert.equal(new Set(rows.flatMap((r) => [r.member_code, r.object_suffix, r.barcode_value])).size, 6);
});

test('the first name can be hidden from the card in the settings', async (t) => {
  const w = await world({ wallet: { ...WALLET_ON, show_name: false } }); t.after(() => cleanup(w));
  await w.link((await w.complete(await w.place())).token);
  assert.equal(w.google.object().accountName, undefined);
});

test('nothing is issued unless everything is in place: token, database, credentials, programme and Wallet switched on', async (t) => {
  const ok = await world(); t.after(() => cleanup(ok));
  const o = await ok.complete(await ok.place());
  for (const bad of [undefined, '', 'x', 'a'.repeat(43), '71123456']) assert.equal((await ok.link(bad)).statusCode, 404, String(bad));
  const none = await world({ env: {} }); t.after(() => cleanup(none));
  const r1 = await none.link((await none.complete(await none.place())).token); assert.equal(r1.statusCode, 404); assert.equal(r1.body.error, 'wallet_unavailable'); assert.equal(r1.body.reason, 'not_configured');
  const off = await world({ wallet: { ...WALLET_ON, google_enabled: false } }); t.after(() => cleanup(off));
  assert.equal((await off.link((await off.place()).token)).body.reason, 'wallet_off');
  const noLoyalty = await world({ rules: { ...RULES, enabled: false } }); t.after(() => cleanup(noLoyalty));
  assert.equal((await noLoyalty.link((await noLoyalty.place()).token)).body.reason, 'loyalty_off');
  const old = await world({ legacy: true }); t.after(() => cleanup(old));
  assert.equal((await old.link((await old.place()).token)).body.reason, 'database_not_ready');
  assert.equal(ok.google.calls.length > -1 && none.google.calls.length + off.google.calls.length + noLoyalty.google.calls.length + old.google.calls.length, 0);   // Google was never contacted
  assert.ok(o.token);
});

test('"Add to Google Wallet" is rate limited, and a Google failure gives a plain error (not Google\'s text)', async (t) => {
  const w = await world(); t.after(() => cleanup(w));
  const o = await w.complete(await w.place());
  w.google.mode.fail = 500;
  const bad = await w.link(o.token); assert.equal(bad.statusCode, 502); assert.deepEqual(bad.body, { error: 'wallet_failed' });
  w.google.mode.fail = null;
  const codes = []; for (let i = 0; i < 14; i++) codes.push((await w.link(o.token)).statusCode);
  assert.ok(codes.includes(429), codes.join());
});

// ------------------------------------------------------------------------------------------- balance updates
test('every change of points updates the card automatically: order completed, manual add and deduct, reward redeemed, reward cancelled', async (t) => {
  const w = await world(); t.after(() => cleanup(w));
  const o = await w.complete(await w.place());
  await w.link(o.token);
  const acc = await w.account(); const balanceOnCard = () => w.google.object().loyaltyPoints.balance.int;
  assert.equal(balanceOnCard(), 6);
  const sync = async () => { const before = w.google.patches().length; await w.worker.tick(); return w.google.patches().length - before; };
  assert.equal(await sync(), 0);                                                                  // nothing changed: nothing sent
  // 1) a second completed order
  await w.complete(await w.place());
  assert.equal((await w.pass())[0].dirty === true || (await w.pass())[0].dirty === 1, true);
  assert.equal(await sync(), 1); assert.equal(balanceOnCard(), 12);
  // 2) manual add and deduct (with a reason, by staff)
  assert.equal((await w.mona('POST', `/loyalty/accounts/${acc.id}/adjust`, { points: 20, reason: 'Birthday gift' })).statusCode, 200);
  assert.equal(await sync(), 1); assert.equal(balanceOnCard(), 32);
  assert.equal((await w.owner('POST', `/loyalty/accounts/${acc.id}/adjust`, { points: -7, reason: 'Correction' })).statusCode, 200);
  assert.equal(await sync(), 1); assert.equal(balanceOnCard(), 25);
  assert.equal(w.google.object().textModulesData[0].body, 'Ready to redeem: Free smoothie');
  // 3) redeeming (view-only keys cannot do this; the order key can)
  await w.mona('POST', `/loyalty/accounts/${acc.id}/verify`);
  const red = await dispatch(w.pub, { method: 'POST', url: '/loyalty/redeem', body: { token: o.token, reward_id: 'free-smoothie' } });
  assert.equal(red.statusCode, 201);
  assert.equal(await sync(), 1); assert.equal(balanceOnCard(), 0); assert.equal(w.google.object().textModulesData[0].body, '10 more points for: Free coffee');
  // 4) the staff cancels that reward: the points come back and so does the card
  const pending = (await w.mona('GET', '/loyalty/redemptions')).body.redemptions;
  assert.equal((await w.mona('POST', `/loyalty/redemptions/${pending[0].id}/cancel`)).statusCode, 200);
  assert.equal(await sync(), 1); assert.equal(balanceOnCard(), 25);
  const [row] = await w.pass(); assert.equal(row.last_synced_balance, 25); assert.equal(Boolean(row.dirty), false);
  // several changes before the next run are sent as ONE update with the final balance
  await w.owner('POST', `/loyalty/accounts/${acc.id}/adjust`, { points: 1, reason: 'one' }); await w.owner('POST', `/loyalty/accounts/${acc.id}/adjust`, { points: 1, reason: 'two' }); await w.owner('POST', `/loyalty/accounts/${acc.id}/adjust`, { points: -5, reason: 'three' });
  assert.equal(await sync(), 1); assert.equal(balanceOnCard(), 22);
  // the update only touches what changes (never the QR, the member number or the class)
  const last = w.google.patches().pop().body; assert.deepEqual(Object.keys(last).sort(), ['accountName', 'loyaltyPoints', 'textModulesData']);
});

test('a change that happens while Google is being updated is not lost', async (t) => {
  const w = await world(); t.after(() => cleanup(w));
  const o = await w.complete(await w.place()); await w.link(o.token); const acc = await w.account();
  await w.owner('POST', `/loyalty/accounts/${acc.id}/adjust`, { points: 4, reason: 'first' });                 // dirty
  w.google.onPatch = async () => { w.google.onPatch = null; await w.owner('POST', `/loyalty/accounts/${acc.id}/adjust`, { points: 30, reason: 'during the update' }); };
  await w.worker.tick();
  assert.equal(w.google.object().loyaltyPoints.balance.int, 10);                                                 // Google got the balance of that moment
  assert.equal(Boolean((await w.pass())[0].dirty), true);                                                        // ... and the card is still marked as out of date
  await w.worker.tick();
  assert.equal(w.google.object().loyaltyPoints.balance.int, 40); assert.equal(Boolean((await w.pass())[0].dirty), false);
});

test('when Google fails the shop keeps working, the update is retried later with a growing delay, and recovers', async (t) => {
  const w = await world(); t.after(() => cleanup(w));
  const o = await w.complete(await w.place()); await w.link(o.token); const acc = await w.account();
  const logs = []; const origErr = console.error; console.error = (...a) => logs.push(a.join(' '));
  try {
    w.google.mode.fail = 503;
    const adj = await w.mona('POST', `/loyalty/accounts/${acc.id}/adjust`, { points: 5, reason: 'during an outage' });
    assert.equal(adj.statusCode, 200); assert.equal(adj.body.balance, 11);                                      // the loyalty change itself is never blocked by Google
    await w.complete(await w.place());                                                                           // orders keep working too
    await w.worker.tick();
    let [row] = await w.pass();
    assert.deepEqual([row.error_count, Boolean(row.dirty)], [1, true]); assert.match(row.last_error, /503/); assert.equal(new Date(row.next_attempt_at).toISOString(), '2026-12-10T10:00:30.000Z');
    const calls = w.google.calls.length; await w.worker.tick();
    assert.equal(w.google.calls.length, calls);                                                                  // too early: no new attempt
    w.clock.t = new Date('2026-12-10T10:00:31Z'); await w.worker.tick();
    [row] = await w.pass(); assert.equal(row.error_count, 2); assert.equal(new Date(row.next_attempt_at).toISOString(), '2026-12-10T10:01:31.000Z');   // 60 s now
    w.google.mode.fail = null; w.clock.t = new Date('2026-12-10T10:02:00Z'); await w.worker.tick();
    [row] = await w.pass(); assert.deepEqual([row.error_count, Boolean(row.dirty), row.last_error, row.next_attempt_at], [0, false, '', null]);
    assert.equal(w.google.object().loyaltyPoints.balance.int, 17);
  } finally { console.error = origErr; }
  assert.ok(!logs.join('\n').includes('PRIVATE KEY') && !logs.join('\n').includes(testPrivatePem.slice(40, 80)));      // nothing secret in the logs
});

test('before migration 009 balance changes work exactly as before (the hook never touches the missing table)', async (t) => {
  const w = await world({ legacy: true }); t.after(() => cleanup(w));
  const o = await w.place(); assert.equal((await w.owner('PUT', `/orders/${o.id}/status`, { status: 'completed' })).statusCode, 200);
  const acc = await w.account(); assert.equal(acc.points_balance, 6);
  assert.equal((await w.mona('POST', `/loyalty/accounts/${acc.id}/adjust`, { points: 3, reason: 'still fine' })).body.balance, 9);
  assert.equal((await w.owner('GET', '/wallet/status')).body.database.wallet, false);
  assert.equal((await w.owner('POST', '/wallet/refresh-all')).statusCode, 503);
  await w.worker.tick(); assert.equal(w.google.calls.length, 0);
});

// ------------------------------------------------------------------------------------------- the link inside the card
test('the card opens "My points" with a view-only key: it shows the points and can never redeem', async (t) => {
  const w = await world(); t.after(() => cleanup(w));
  const mine = await w.complete(await w.place()); const other = await w.complete(await w.place({ phone: '03987654', name: 'Karim Nader', quantity: 1 }));
  await w.link(mine.token); await w.link(other.token);
  const keyOf = (n) => /#w=(.+)$/.exec([...w.google.objects.values()][n].linksModuleData.uris[0].uri)[1];
  const view = await dispatch(w.pub, { method: 'POST', url: '/loyalty/me', body: { wallet_key: keyOf(0) } });
  assert.equal(view.statusCode, 200); assert.deepEqual([view.body.balance, view.body.can_redeem], [6, false]);
  const raw = JSON.stringify(view.body); for (const s of ['71123456', '+96171123456', 'Sara', 'Haddad']) assert.ok(!raw.includes(s));
  assert.equal((await dispatch(w.pub, { method: 'POST', url: '/loyalty/me', body: { wallet_key: keyOf(1) } })).body.balance, 3);   // each card shows its own customer
  assert.equal((await dispatch(w.pub, { method: 'POST', url: '/loyalty/me', body: { token: mine.token } })).body.can_redeem, true);
  // the key is not accepted for redeeming, in any way
  for (const body of [{ wallet_key: keyOf(0), reward_id: 'free-coffee' }, { token: keyOf(0), reward_id: 'free-coffee' }]) { const r = await dispatch(w.pub, { method: 'POST', url: '/loyalty/redeem', body }); assert.ok([400, 404].includes(r.statusCode), JSON.stringify(body)); }
  assert.equal((await w.account()).points_balance, 6); assert.equal((await w.db.query('SELECT count(*) AS n FROM loyalty_redemptions')).rows[0].n, 0);
  // forged or damaged keys show nothing
  const good = keyOf(0); const [suffix, mac] = good.split('.');
  for (const bad of [`${suffix}.${'A'.repeat(32)}`, `${suffix}.${mac.slice(0, 31)}${mac.endsWith('x') ? 'y' : 'x'}`, `${keyOf(1).split('.')[0]}.${mac}`, suffix, mac, '', `${suffix}.${mac}.extra`, 'x.y']) {
    const r = await dispatch(w.pub, { method: 'POST', url: '/loyalty/me', body: { wallet_key: bad } }); assert.equal(r.statusCode, 404, bad);
  }
});

// ------------------------------------------------------------------------------------------- the dashboard
test('dashboard: status shows facts only; only a Super Admin can see or use the Wallet controls', async (t) => {
  const w = await world(); t.after(() => cleanup(w));
  await w.link((await w.complete(await w.place())).token);
  const st = await w.owner('GET', '/wallet/status'); assert.equal(st.statusCode, 200);
  assert.deepEqual([st.body.credentials.configured, st.body.credentials.issuer_id_set, st.body.credentials.service_account_email, st.body.credentials.class_id], [true, true, SA_EMAIL, `${ISSUER}.mooncafe_loyalty`]);
  assert.deepEqual([st.body.available.ok, st.body.google_enabled, st.body.base_url, st.body.nearby], [true, true, SITE, { enabled: true, latitude: 33.622093, longitude: 35.410256 }]);
  assert.deepEqual(st.body.passes, { total: 1, waiting: 0, failing: 0 });
  const raw = JSON.stringify(st.body); for (const s of ['PRIVATE KEY', testPrivatePem.slice(40, 80), 'private_key', 'test-access-token']) assert.ok(!raw.includes(s), `leaked: ${s}`);
  for (const [m, u] of [['GET', '/wallet/status'], ['POST', '/wallet/check'], ['POST', '/wallet/sync-class'], ['POST', '/wallet/refresh-all']]) {
    assert.equal((await w.mona(m, u)).statusCode, 403, `manager ${u}`); assert.equal((await w.ahmad(m, u)).statusCode, 403, `staff ${u}`);
    assert.equal((await dispatch(w.adm, { method: m, url: u, headers: H })).statusCode, 401, `visitor ${u}`);
  }
  assert.equal((await w.mona('PUT', '/settings/wallet', WALLET_ON)).statusCode, 403);
  // an unfinished setup is described, not hidden
  const none = await world({ env: {} }); t.after(() => cleanup(none));
  const ns = (await none.owner('GET', '/wallet/status')).body; assert.deepEqual([ns.credentials.configured, ns.credentials.problem, ns.available.reason], [false, 'missing_issuer_id', 'not_configured']);
});

test('dashboard: "check connection" explains what is wrong; "sync design" and "refresh all" work', async (t) => {
  const w = await world(); t.after(() => cleanup(w));
  assert.deepEqual((await w.owner('POST', '/wallet/check')).body, { ok: true, state: 'class_missing', http_status: 404, steps: { key: true, issuer: true, class: false } });   // keys work, the class does not exist yet
  assert.equal((await w.owner('POST', '/wallet/sync-class')).statusCode, 200); assert.equal(w.google.classes.size, 1);
  assert.deepEqual((await w.owner('POST', '/wallet/check')).body, { ok: true, state: 'class_exists', http_status: 200, steps: { key: true, issuer: true, class: true } });
  w.google.mode.denied = true; const denied = (await w.owner('POST', '/wallet/check')).body;
  assert.deepEqual([denied.ok, denied.state, denied.http_status, denied.google_message], [false, 'not_allowed', 403, 'The caller does not have permission']);      // Google's own status and words
  w.google.mode.denied = false;
  const rejected = await world(); t.after(() => cleanup(rejected));                                              // a key Google does not accept at all
  rejected.google.mode.tokenFail = true;
  assert.equal((await rejected.owner('POST', '/wallet/check')).body.state, 'token_failed');
  const none = await world({ env: {} }); t.after(() => cleanup(none));
  assert.deepEqual((await none.owner('POST', '/wallet/check')).body, { ok: false, state: 'no_credentials', problem: 'missing_issuer_id', steps: { key: false, issuer: null, class: null } });
  // changing the programme name / location / Nearby switch reaches Google when the design is synced
  assert.equal((await w.owner('PUT', '/settings/wallet', { ...WALLET_ON, program_name_en: 'Moon Rewards', nearby_enabled: false })).statusCode, 200);
  await w.owner('POST', '/wallet/sync-class');
  const cls = w.google.classes.get(`${ISSUER}.mooncafe_loyalty`); assert.equal(cls.programName, 'Moon Rewards'); assert.deepEqual(cls.merchantLocations, []);
  await w.owner('PUT', '/settings/wallet', { ...WALLET_ON, latitude: 33.6, longitude: 35.4 }); await w.owner('POST', '/wallet/sync-class');
  assert.deepEqual(w.google.classes.get(`${ISSUER}.mooncafe_loyalty`).merchantLocations, [{ latitude: 33.6, longitude: 35.4 }]);
  // refresh all marks every card as out of date, and the next run sends them
  await w.link((await w.complete(await w.place())).token); await w.worker.tick();
  assert.equal((await w.owner('POST', '/wallet/refresh-all')).statusCode, 200);
  assert.equal(Boolean((await w.pass())[0].dirty), true); const before = w.google.patches().length; await w.worker.tick(); assert.equal(w.google.patches().length, before + 1);
});

test('wallet settings are validated (colour, coordinates, https site address)', async (t) => {
  const w = await world(); t.after(() => cleanup(w));
  const put = (v) => w.owner('PUT', '/settings/wallet', { ...WALLET_ON, ...v });
  assert.equal((await put({})).statusCode, 200);
  for (const bad of [{ background_color: 'yellow' }, { latitude: 95 }, { longitude: 181 }, { site_url: 'http://insecure.example' }, { site_url: 'javascript:alert(1)' }, { program_name_en: '' }, { program_name_ar: 'x'.repeat(41) }]) assert.equal((await put(bad)).statusCode, 400, JSON.stringify(bad));
  assert.deepEqual((await w.owner('GET', '/bootstrap')).body.settings.wallet.site_url, SITE);
});

test('the dashboard finds a customer by the member number or the QR content of a card', async (t) => {
  const w = await world(); t.after(() => cleanup(w));
  await w.link((await w.complete(await w.place())).token); const [row] = await w.pass();
  for (const q of [row.member_code, row.member_code.toLowerCase(), row.barcode_value]) assert.deepEqual((await w.mona('GET', `/loyalty/accounts?q=${encodeURIComponent(q)}`)).body.accounts.map((a) => a.phone), ['+96171123456'], q);
  assert.deepEqual((await w.mona('GET', '/loyalty/accounts?q=MC-999999')).body.accounts, []);
  assert.equal((await w.ahmad('GET', `/loyalty/accounts?q=${row.member_code}`)).statusCode, 403);                // staff cannot look customers up
});

test('the shop tells the menu page whether to show the Google Wallet button', async (t) => {
  const on = await world(); t.after(() => cleanup(on));
  assert.equal((await dispatch(on.pub, { method: 'GET', url: '/store' })).body.wallet.google, true);
  for (const [name, opts] of [['switched off', { wallet: { ...WALLET_ON, google_enabled: false } }], ['no credentials', { env: {} }], ['loyalty off', { rules: { ...RULES, enabled: false } }], ['old database', { legacy: true }]]) {
    const w = await world(opts); t.after(() => cleanup(w));
    assert.equal((await dispatch(w.pub, { method: 'GET', url: '/store' })).body.wallet.google, false, name);
  }
});

test('the site address from PUBLIC_BASE_URL (when set) wins over the dashboard setting', async (t) => {
  const w = await world({ config: { publicBaseUrl: 'https://cafe.example.com' } }); t.after(() => cleanup(w));
  const r = await w.link((await w.complete(await w.place())).token);
  assert.deepEqual(decodeJwt(r.body.url.split('/save/')[1]).payload.origins, ['https://cafe.example.com']);
  assert.equal(w.google.classes.get(`${ISSUER}.mooncafe_loyalty`).programLogo.sourceUri.uri, 'https://cafe.example.com/assets/icon-512.png');
  assert.match(w.google.object().linksModuleData.uris[0].uri, /^https:\/\/cafe\.example\.com\/loyalty#w=/);
});

test('no secret value exists anywhere in the project files', () => {
  const fs = require('fs'); const root = path.join(__dirname, '..');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.name === 'node_modules' || e.name === '.git' ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const FAKE_TEST_EMAILS = ['wallet@moon-cafe-wallet.iam.gserviceaccount.com', 'moon-cafe-wallet-service@moon-cafe-wallet.iam.gserviceaccount.com'];          // throw-away addresses used by the simulated Google in the tests
  const files = walk(root).filter((f) => /\.(js|json|md|sql|yaml|yml|html|css|txt|example)$/.test(f) && !f.endsWith('wallet-google.test.js') && !f.endsWith('fake-google.js'));
  const hits = files.filter((f) => { const text = fs.readFileSync(f, 'utf8'); return /BEGIN (RSA |EC )?PRIVATE KEY|"private_key"\s*:\s*"-----/.test(text) || (text.match(/[\w.-]+@[\w.-]+\.iam\.gserviceaccount\.com/g) || []).some((e) => !FAKE_TEST_EMAILS.includes(e)); });
  assert.deepEqual(hits.map((f) => path.relative(root, f)), []);
});


test('the dashboard actions are logged (admin id only), never with secrets, and Google failures come back as a clear result with the real HTTP status', async (t) => {
  const w = await world(); t.after(() => cleanup(w));
  const lines = []; const log = console.log; const err = console.error; console.log = (...a) => lines.push(a.join(' ')); console.error = (...a) => lines.push(a.join(' '));
  try {
    await w.owner('POST', '/wallet/check');                                                                     // class does not exist yet
    w.google.mode.denied = true; const denied = await w.owner('POST', '/wallet/check'); w.google.mode.denied = false;
    assert.deepEqual([denied.statusCode, denied.body.ok, denied.body.state, denied.body.http_status], [200, false, 'not_allowed', 403]);
    // Google refuses the class (for example a bad logo address): the answer is a RESULT with Google's status and message, not a crash
    w.google.mode.fail = 400; const sync = await w.owner('POST', '/wallet/sync-class'); w.google.mode.fail = null;
    assert.equal(sync.statusCode, 200); assert.deepEqual([sync.body.ok, sync.body.error, sync.body.http_status, sync.body.code], [false, 'wallet_failed', 400, 'google_error']);
    assert.match(sync.body.message, /Creating the class failed \(400\): Backend error/);
    const good = await w.owner('POST', '/wallet/sync-class'); assert.deepEqual([good.body.ok, good.body.result], [true, 'created']);
    await w.owner('POST', '/wallet/refresh-all');
    const none = await world({ env: {} }); t.after(() => cleanup(none));
    const ns = await none.owner('POST', '/wallet/sync-class'); assert.deepEqual([ns.statusCode, ns.body.ok, ns.body.error], [200, false, 'not_configured']); assert.match(ns.body.message, /missing_issuer_id/);
  } finally { console.log = log; console.error = err; }
  const text = lines.join('\n');
  assert.match(text, /\[wallet\] admin 1 requested "check connection"/); assert.match(text, /\[wallet\] check connection: class_missing \(HTTP 404\)/);
  assert.match(text, /\[wallet\] check connection: not_allowed \(HTTP 403\) - The caller does not have permission/);
  assert.match(text, /requested "sync card design"/); assert.match(text, /card design sync failed \(HTTP 400, google_error\)/); assert.match(text, /card design synced with Google \(created\)/); assert.match(text, /requested "refresh all cards"/);
  for (const secret of ['PRIVATE KEY', testPrivatePem.slice(40, 80), 'test-access-token', 'private_key', 'owner@moon.cafe']) assert.ok(!text.includes(secret), `logged: ${secret}`);
});
