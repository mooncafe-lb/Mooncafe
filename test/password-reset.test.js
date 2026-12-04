'use strict';
// Forgotten dashboard password without e-mail: recovery key and one-time links, single use, expiry, hashed storage, no user enumeration.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const path = require('path');
const origResolve = Module._resolveFilename;
Module._resolveFilename = function resolve(request, ...rest) {
  return request === 'express' ? path.join(__dirname, 'helpers', 'mock-express.js') : origResolve.call(this, request, ...rest);
};
const { dispatch } = require('./helpers/mock-express');
const { createTestDb } = require('./helpers/db');
const auth = require('../server/lib/auth');
const users = require('../server/lib/users');
const { createAdminRouter } = require('../server/lib/adminRouter');

const KEY = 'recovery-key-0123456789-abcdefghijklmnop';          // 40 characters
const PW = 'correct horse battery';
const NEW_PW = 'a completely new password';
const H = { 'x-requested-with': 'mc-admin' };

async function site({ migrations, recoveryKey = KEY } = {}) {
  const db = createTestDb(migrations ? { migrations } : undefined);
  const config = { sessionSecret: 's'.repeat(40), setupToken: 'setup-token-123', isProd: false, recoveryKey };
  await auth.setupFirstAdmin(db, config, { token: 'setup-token-123', email: 'owner@moon.cafe', full_name: 'Rita Owner', password: PW });
  const actor = async (id) => auth.publicAdmin((await db.query('SELECT id, email, username, full_name, role FROM admins WHERE id = $1', [id])).rows[0]);
  const boss = await actor(1);
  const mk = async (full_name, username, role) => users.createUser(db, boss, { full_name, username, role, password: PW });
  const manager = (await mk('Mona Manager', 'mona', 'manager')).id; const ahmad = (await mk('Ahmad Khalil', 'ahmad', 'staff')).id; const second = (await mk('Layla Aoun', 'layla', 'staff')).id;
  const clock = { now: new Date('2026-11-25T10:00:00Z') };
  const adm = createAdminRouter({ db, config, now: () => clock.now });
  const post = (url, body, headers = H, cookies = {}) => dispatch(adm, { method: 'POST', url, body, headers, cookies });
  const login = async (who, password = PW) => {
    const r = await post('/login', { login: who, password });
    return r.statusCode === 200 ? { mc_session: r.cookiesSet.mc_session.value } : null;
  };
  const as = (cookies) => (method, url, body) => dispatch(adm, { method, url, body, headers: H, cookies });
  return { db, config, adm, clock, post, login, as, boss, ids: { boss: 1, manager, ahmad, second } };
}
const tokensInDb = async (db) => (await db.query('SELECT * FROM admin_password_resets ORDER BY id')).rows;

test('recovery with the key: a token is issued, stored only as a hash, and works for one reset', async () => {
  const s = await site();
  const r = await s.post('/password/recover', { login: 'ahmad', recovery_key: KEY });
  assert.equal(r.statusCode, 200); assert.match(r.body.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(new Date(r.body.expires_at).toISOString(), '2026-11-25T10:15:00.000Z');                     // 15 minutes
  const rows = await tokensInDb(s.db);
  assert.equal(rows.length, 1); assert.notEqual(rows[0].token_hash, r.body.token);                       // never the token itself
  assert.equal(rows[0].token_hash, auth.tokenHash(r.body.token, s.config.sessionSecret)); assert.equal(JSON.stringify(rows).includes(r.body.token), false);
  assert.equal(r.headers['Cache-Control'], 'no-store');
  assert.equal((await s.post('/password/check', { token: r.body.token })).statusCode, 200);
  const done = await s.post('/password/reset', { token: r.body.token, new_password: NEW_PW });
  assert.equal(done.statusCode, 200);
  assert.ok(await s.login('ahmad', NEW_PW)); assert.equal(await s.login('ahmad', PW), null);               // new password works, old one does not
  const again = await s.post('/password/reset', { token: r.body.token, new_password: 'yet another password!' });
  assert.equal(again.statusCode, 404); assert.equal(again.body.error, 'invalid_token');                  // single use
  assert.equal((await s.post('/password/check', { token: r.body.token })).statusCode, 404);
  assert.equal(await s.login('ahmad', 'yet another password!'), null);
});

test('recovery works with username or e-mail and keeps role and permissions', async () => {
  const s = await site();
  const t = (await s.post('/password/recover', { login: 'OWNER@moon.cafe', recovery_key: KEY })).body.token;
  assert.equal((await s.post('/password/reset', { token: t, new_password: NEW_PW })).statusCode, 200);
  const cookies = await s.login('owner@moon.cafe', NEW_PW); assert.ok(cookies);
  const boot = (await s.as(cookies)('GET', '/bootstrap')).body;
  assert.deepEqual([boot.me.role, boot.me.name], ['super_admin', 'Rita Owner']); assert.ok(boot.settings);
  const staffToken = (await s.post('/password/recover', { login: 'ahmad', recovery_key: KEY })).body.token;
  await s.post('/password/reset', { token: staffToken, new_password: NEW_PW });
  const staff = (await s.as(await s.login('ahmad', NEW_PW))('GET', '/bootstrap')).body;
  assert.equal(staff.me.role, 'staff'); assert.equal(staff.settings, null);                                // a reset never changes what the account may do
});

test('wrong key, unknown account and disabled account all get the SAME answer (no account enumeration)', async () => {
  const s = await site();
  await users.updateUser(s.db, s.boss, s.ids.second, { full_name: 'Layla Aoun', username: 'layla', is_active: false });
  const attempts = [['ahmad', 'wrong-key-0123456789-abcdefghijklmnopqrstu'], ['nobody', KEY], ['nobody', 'wrong'], ['layla', KEY], ['ahmad', '']];
  const answers = [];
  for (const [login, key] of attempts) {
    const r = await dispatch(createAdminRouter({ db: s.db, config: s.config, now: () => s.clock.now }), { method: 'POST', url: '/password/recover', headers: H, body: { login, recovery_key: key } });
    answers.push([r.statusCode, JSON.stringify(r.body)]);
  }
  for (const a of answers.slice(0, 4)) assert.deepEqual(a, [401, JSON.stringify({ error: 'invalid_recovery' })]);
  assert.equal(answers[4][0], 400);                                                                        // an empty key is just invalid input
  assert.equal((await tokensInDb(s.db)).length, 0);                                                        // nothing was issued
});

test('tokens expire (15 minutes for recovery) and the unused one is replaced by a newer one', async () => {
  const s = await site();
  const t1 = (await s.post('/password/recover', { login: 'ahmad', recovery_key: KEY })).body.token;
  s.clock.now = new Date('2026-11-25T10:14:59Z'); assert.equal((await s.post('/password/check', { token: t1 })).statusCode, 200);
  s.clock.now = new Date('2026-11-25T10:15:01Z');
  assert.equal((await s.post('/password/check', { token: t1 })).statusCode, 404);
  assert.equal((await s.post('/password/reset', { token: t1, new_password: NEW_PW })).statusCode, 404);
  assert.ok(await s.login('ahmad', PW));                                                                   // the old password still works: nothing changed
  const t2 = (await s.post('/password/recover', { login: 'ahmad', recovery_key: KEY })).body.token;
  const t3 = (await s.post('/password/recover', { login: 'ahmad', recovery_key: KEY })).body.token;
  assert.equal((await s.post('/password/check', { token: t2 })).statusCode, 404);                          // replaced
  assert.equal((await s.post('/password/check', { token: t3 })).statusCode, 200);
});

test('a weak password does not use up the token; guessed or foreign tokens do nothing', async () => {
  const s = await site();
  const t = (await s.post('/password/recover', { login: 'ahmad', recovery_key: KEY })).body.token;
  const weak = await s.post('/password/reset', { token: t, new_password: 'short' });
  assert.equal(weak.statusCode, 400); assert.equal(weak.body.errors.new_password, 'too_short');
  assert.equal((await s.post('/password/check', { token: t })).statusCode, 200);                           // still usable
  for (const guess of ['', 'a'.repeat(43), 'x'.repeat(42), `${t}x`, t.slice(0, 20), '../../etc/passwd', "' OR 1=1 --"]) {
    const r = await s.post('/password/reset', { token: guess, new_password: NEW_PW });
    assert.ok([400, 404].includes(r.statusCode), guess); assert.ok(!(r.body && r.body.ok));
  }
  assert.ok(await s.login('ahmad', PW) && await s.login('owner@moon.cafe', PW));                           // nobody lost access or got locked out of the wrong account
  assert.equal((await s.post('/password/reset', { token: t, new_password: NEW_PW })).statusCode, 200);
  assert.ok(await s.login('owner@moon.cafe', PW) && await s.login('layla', PW));                            // other accounts untouched
});

test('a reset signs the account out everywhere and clears a lockout; other accounts stay signed in', async () => {
  const s = await site();
  const ahmadSession = await s.login('ahmad'); const otherSession = await s.login('layla');
  assert.equal((await s.as(ahmadSession)('GET', '/orders')).statusCode, 200);
  for (let i = 0; i < 5; i++) await s.post('/login', { login: 'ahmad', password: 'wrong password!' });
  assert.equal((await s.post('/login', { login: 'ahmad', password: PW })).statusCode, 429);                // locked
  const t = (await s.post('/password/recover', { login: 'ahmad', recovery_key: KEY })).body.token;
  await s.post('/password/reset', { token: t, new_password: NEW_PW });
  assert.equal((await s.as(ahmadSession)('GET', '/orders')).statusCode, 401);                              // old browser session is gone
  assert.equal((await s.as(otherSession)('GET', '/orders')).statusCode, 200);
  assert.ok(await s.login('ahmad', NEW_PW));                                                               // and the lock is cleared
});

test('recovery is off without a long key; the endpoint is rate limited and needs the CSRF header', async () => {
  for (const key of ['', 'short-key']) {
    const s = await site({ recoveryKey: key });
    const r = await s.post('/password/recover', { login: 'ahmad', recovery_key: key || 'x' });
    assert.equal(r.statusCode, 403); assert.equal(r.body.error, 'recovery_disabled');
    assert.equal((await dispatch(s.adm, { method: 'GET', url: '/session' })).body.recovery_configured, false);
  }
  const s = await site();
  assert.equal((await dispatch(s.adm, { method: 'GET', url: '/session' })).body.recovery_configured, true);
  assert.equal((await s.post('/password/recover', { login: 'ahmad', recovery_key: KEY }, {})).statusCode, 403);   // no CSRF header
  assert.equal((await s.post('/password/reset', { token: 'a'.repeat(43), new_password: NEW_PW }, {})).statusCode, 403);
  const codes = []; for (let i = 0; i < 7; i++) codes.push((await s.post('/password/recover', { login: 'ahmad', recovery_key: 'x'.repeat(50) })).statusCode);
  assert.ok(codes.includes(429), codes.join());                                                            // guessing is throttled
});

test('Super Admin makes a one-time link for anyone; a Manager only for staff; staff for nobody', async () => {
  const s = await site();
  const boss = s.as(await s.login('owner@moon.cafe')); const mona = s.as(await s.login('mona')); const ahmad = s.as(await s.login('ahmad'));
  const link = await boss('POST', `/users/${s.ids.ahmad}/reset-link`);
  assert.equal(link.statusCode, 201); assert.equal(link.body.path, `/admin/#/reset/${link.body.token}`);
  assert.equal(new Date(link.body.expires_at).toISOString(), '2026-11-25T10:30:00.000Z');                  // 30 minutes
  assert.equal((await tokensInDb(s.db))[0].created_by, 1); assert.notEqual((await tokensInDb(s.db))[0].token_hash, link.body.token);
  assert.equal((await mona('POST', `/users/${s.ids.second}/reset-link`)).statusCode, 201);                  // manager -> staff
  assert.equal((await mona('POST', `/users/1/reset-link`)).statusCode, 403);                               // manager -> owner: no
  assert.equal((await mona('POST', `/users/${s.ids.manager}/reset-link`)).statusCode, 403);
  assert.equal((await ahmad('POST', `/users/${s.ids.second}/reset-link`)).statusCode, 403);                // staff -> nobody
  assert.equal((await dispatch(s.adm, { method: 'POST', url: `/users/${s.ids.ahmad}/reset-link`, headers: H })).statusCode, 401);   // not signed in
  assert.equal((await boss('POST', `/users/9999/reset-link`)).statusCode, 404);
  // the employee uses the link once
  assert.equal((await s.post('/password/reset', { token: link.body.token, new_password: NEW_PW })).statusCode, 200);
  assert.ok(await s.login('ahmad', NEW_PW));
  assert.equal((await s.post('/password/reset', { token: link.body.token, new_password: 'second try password' })).statusCode, 404);
  assert.equal((await ahmad('GET', '/orders')).statusCode, 401);                                           // the old session was closed by the reset
});

test('a link for a disabled account is refused, and an old link dies when the account is disabled later', async () => {
  const s = await site();
  const boss = s.as(await s.login('owner@moon.cafe'));
  const link = (await boss('POST', `/users/${s.ids.ahmad}/reset-link`)).body;
  assert.equal((await boss('PUT', `/users/${s.ids.ahmad}`, { full_name: 'Ahmad Khalil', username: 'ahmad', is_active: false })).statusCode, 200);
  assert.equal((await s.post('/password/reset', { token: link.token, new_password: NEW_PW })).statusCode, 404);
  assert.equal((await boss('POST', `/users/${s.ids.ahmad}/reset-link`)).statusCode, 409);
  assert.equal(await s.login('ahmad', NEW_PW), null);
});

test('before migration 007 the reset endpoints are off and normal sign-in is unaffected', async () => {
  const s = await site({ migrations: ['001_init.sql', '002_menu_structure.sql', '004_admin_security.sql', '005_staff_and_order_tracking.sql', '006_order_tracking.sql'] });
  const session = (await dispatch(s.adm, { method: 'GET', url: '/session' })).body;
  assert.equal(session.ready, true); assert.equal(session.reset_ready, false);
  assert.equal((await s.post('/password/recover', { login: 'ahmad', recovery_key: KEY })).statusCode, 503);
  assert.equal((await s.post('/password/reset', { token: 'a'.repeat(43), new_password: NEW_PW })).statusCode, 503);
  assert.equal((await s.as(await s.login('owner@moon.cafe'))('POST', `/users/${s.ids.ahmad}/reset-link`)).statusCode, 503);
  assert.ok(await s.login('ahmad', PW));
});
