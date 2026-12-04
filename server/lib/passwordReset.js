'use strict';
// Dashboard password recovery without e-mail. Two safe ways to obtain a one-time token:
//   1) recover(): the person proves they control the Render settings by giving ADMIN_RECOVERY_KEY (32+ random characters).
//   2) createLink(): a signed-in Super Admin (any account) or Manager (staff accounts only) makes a one-time link for an employee.
// A token expires, works once, is stored only as a keyed hash, and sets a new password only through resetWithToken().
// There is no endpoint that lets an anonymous visitor ask for a reset.
const crypto = require('crypto');
const S = require('./validate');
const { httpError } = require('./util');
const auth = require('./auth');
const { can, normalizeRole } = require('./permissions');

const RECOVERY_TTL_MS = 15 * 60 * 1000;
const LINK_TTL_MS = 30 * 60 * 1000;
const MIN_KEY_LENGTH = 32;
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;
const iso = (d) => d.toISOString();
const truthy = (v) => v === true || v === 1 || v === 't';

const recoveryEnabled = (config) => typeof config.recoveryKey === 'string' && config.recoveryKey.length >= MIN_KEY_LENGTH;

// comparing keyed digests (not the secrets themselves) keeps the check constant-time for any input length
function keyMatches(config, given) {
  const a = Buffer.from(auth.tokenHash(String(given), config.sessionSecret), 'hex');
  const b = Buffer.from(auth.tokenHash(config.recoveryKey, config.sessionSecret), 'hex');
  return crypto.timingSafeEqual(a, b);
}

async function issueToken(db, config, adminId, { createdBy = null, ttlMs, now }) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(now.getTime() + ttlMs);
  await db.withTransaction(async (client) => {
    // a newer token replaces any unused older one for the same account
    await client.query('UPDATE admin_password_resets SET used_at = $1 WHERE admin_id = $2 AND used_at IS NULL', [iso(now), adminId]);
    await client.query('INSERT INTO admin_password_resets (admin_id, token_hash, created_by, expires_at) VALUES ($1,$2,$3,$4)',
      [adminId, auth.tokenHash(token, config.sessionSecret), createdBy, iso(expires)]);
  });
  return { token, expires_at: iso(expires) };
}

// ---- 1) recovery key
const recoverShape = S.obj({ login: S.str({ min: 1, max: 254 }), recovery_key: S.str({ min: 1, max: 500, trim: false }) });

async function recover(db, config, raw, now = new Date()) {
  if (!recoveryEnabled(config)) throw httpError(403, 'recovery_disabled');
  const input = S.parse(recoverShape, raw);
  const who = input.login.toLowerCase();
  const admin = (await db.query('SELECT id, is_active FROM admins WHERE lower(email) = $1 OR lower(username) = $1', [who])).rows[0];
  const keyOk = keyMatches(config, input.recovery_key);
  // wrong key, unknown account and disabled account all look exactly the same from outside
  if (!keyOk || !admin || !truthy(admin.is_active)) {
    console.warn('[auth] a password recovery attempt was rejected');
    throw httpError(401, 'invalid_recovery');
  }
  const issued = await issueToken(db, config, admin.id, { ttlMs: RECOVERY_TTL_MS, now });
  console.log(`[auth] recovery token issued for admin ${admin.id}`);
  return issued;
}

// ---- 2) one-time link made by a signed-in administrator
async function createLink(db, config, actor, targetId, now = new Date()) {
  const target = (await db.query('SELECT id, role, is_active FROM admins WHERE id = $1', [targetId])).rows[0];
  if (!target) throw httpError(404, 'not_found');
  const canAll = can(actor.role, 'users.manage_all');
  if (!canAll && !(can(actor.role, 'users.manage_staff') && normalizeRole(target.role) === 'staff')) throw httpError(403, 'forbidden');
  if (!truthy(target.is_active)) throw httpError(409, 'account_disabled');
  const issued = await issueToken(db, config, target.id, { createdBy: actor.id, ttlMs: LINK_TTL_MS, now });
  console.log(`[auth] reset link created for admin ${target.id} by admin ${actor.id}`);
  return issued;
}

// ---- using a token
async function liveToken(db, config, token, now) {
  if (typeof token !== 'string' || !TOKEN_FORMAT.test(token)) return null;
  const row = (await db.query(
    'SELECT id, admin_id FROM admin_password_resets WHERE token_hash = $1 AND used_at IS NULL AND expires_at > $2', [auth.tokenHash(token, config.sessionSecret), iso(now)])).rows[0];
  return row || null;
}

async function checkToken(db, config, token, now = new Date()) {
  if (!(await liveToken(db, config, token, now))) throw httpError(404, 'invalid_token');
}

const resetShape = S.obj({ token: S.str({ min: 1, max: 100, trim: false }), new_password: auth.newPasswordRule });

async function resetWithToken(db, config, raw, now = new Date()) {
  const input = S.parse(resetShape, raw);                    // a weak password is refused BEFORE the token is used up
  const hash = await auth.hashPassword(input.new_password);
  const adminId = await db.withTransaction(async (client) => {
    if (!TOKEN_FORMAT.test(input.token)) return null;
    // atomic: only one request can ever consume a token
    const used = await client.query(
      'UPDATE admin_password_resets SET used_at = $1 WHERE token_hash = $2 AND used_at IS NULL AND expires_at > $1 RETURNING admin_id',
      [iso(now), auth.tokenHash(input.token, config.sessionSecret)]);
    if (!used.rows[0]) return null;
    const id = used.rows[0].admin_id;
    const done = await client.query('UPDATE admins SET password_hash = $1, failed_attempts = 0, locked_until = NULL WHERE id = $2 AND is_active = true RETURNING id', [hash, id]);
    if (!done.rows[0]) throw httpError(404, 'invalid_token');   // disabled account: rolls the token use back too
    await client.query('DELETE FROM admin_sessions WHERE admin_id = $1', [id]);                // every signed-in browser of that admin is signed out
    await client.query('UPDATE admin_password_resets SET used_at = $1 WHERE admin_id = $2 AND used_at IS NULL', [iso(now), id]);
    return id;
  });
  if (!adminId) throw httpError(404, 'invalid_token');
  console.log(`[auth] password reset completed for admin ${adminId}`);
}

module.exports = { recover, createLink, checkToken, resetWithToken, recoveryEnabled, RECOVERY_TTL_MS, LINK_TTL_MS, MIN_KEY_LENGTH };
