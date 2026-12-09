'use strict';
// Moon Cafe loyalty program. It reuses what the shop already has: orders (phone, items total, the "completed" status), the settings
// table (program rules, editable in Admin), admin roles and the order tracking token (the customer's secret key).
//   * points are added in the SAME transaction that marks an order "completed", once per order (unique index + ON CONFLICT DO NOTHING)
//   * every change of a balance is a row in loyalty_transactions (the ledger) and is applied with ONE atomic UPDATE that can never go below 0
//   * customers can only look at their own balance (through the tracking token of one of their orders) and ask for a reward;
//     they can never choose a number of points: costs and rates come from the settings stored on the server
const crypto = require('crypto');
const S = require('./validate');
const { httpError } = require('./util');
const dates = require('./dates');
const { normalizePhone } = require('./whatsapp');
const { SHAPES, DEFAULTS } = require('./settings');
const { TOKEN } = require('./tracking');
const { can } = require('./permissions');

async function config(client) {
  const row = (await client.query("SELECT value FROM settings WHERE key = 'loyalty'")).rows[0];
  const stored = row ? (typeof row.value === 'string' ? JSON.parse(row.value) : row.value) : {};
  return { ...DEFAULTS.loyalty, ...stored };
}
const pointsFor = (subtotal, cfg) => Math.floor(Number(subtotal) / cfg.per_lbp) * cfg.earn_points;

async function getOrCreateAccount(client, phone, name = '') {
  await client.query('INSERT INTO loyalty_accounts (phone, name) VALUES ($1, $2) ON CONFLICT (phone) DO NOTHING', [phone, String(name).slice(0, 100)]);
  return (await client.query('SELECT * FROM loyalty_accounts WHERE phone = $1', [phone])).rows[0];
}

// Other parts of the shop (the Google Wallet card) can ask to be told, inside the same transaction, that a balance changed.
let balanceHook = null;
const setBalanceHook = (fn) => { balanceHook = fn; };

// one atomic balance change + its ledger row. Returns the new balance, or null when it would go below zero.
async function applyChange(client, { account, points, type, orderId = null, redemptionId = null, reason = '', actor = null }) {
  const gained = Math.max(points, 0);
  const upd = await client.query(
    'UPDATE loyalty_accounts SET points_balance = points_balance + $1, lifetime_points = lifetime_points + $2 WHERE id = $3 AND points_balance + $1 >= 0 RETURNING points_balance',
    [points, gained, account.id]);
  if (!upd.rows[0]) return null;
  const balance = upd.rows[0].points_balance;
  await client.query(
    'INSERT INTO loyalty_transactions (account_id, order_id, redemption_id, type, points, balance_after, reason, admin_id, actor_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [account.id, orderId, redemptionId, type, points, balance, String(reason).slice(0, 200), actor ? actor.id : null, actor ? actor.name : '']);
  if (balanceHook) await balanceHook(client, account.id);
  return balance;
}

// ---- earning: called inside the transaction that sets an order to "completed"
async function awardForOrder(client, orderId) {
  const cfg = await config(client);
  if (!cfg.enabled) return { skipped: 'disabled' };
  const order = (await client.query('SELECT id, phone, customer_name, subtotal_lbp, status FROM orders WHERE id = $1', [orderId])).rows[0];
  if (!order || order.status !== 'completed') return { skipped: 'not_completed' };          // cancelled / unfinished orders never earn
  const points = pointsFor(order.subtotal_lbp, cfg);                                        // items only: the delivery fee is not part of subtotal_lbp
  if (points <= 0) return { skipped: 'no_points' };
  const already = (await client.query("SELECT id FROM loyalty_transactions WHERE order_id = $1 AND type = 'earn'", [orderId])).rows[0];
  if (already) return { skipped: 'already_awarded' };
  const account = await getOrCreateAccount(client, order.phone, order.customer_name);
  // the unique index makes the second of two simultaneous attempts do nothing (it waits for the first, then conflicts)
  const claim = await client.query(
    "INSERT INTO loyalty_transactions (account_id, order_id, type, points, balance_after, reason) VALUES ($1,$2,'earn',$3,0,'') ON CONFLICT DO NOTHING RETURNING id",
    [account.id, orderId, points]);
  if (!claim.rows[0]) return { skipped: 'already_awarded' };
  const upd = await client.query('UPDATE loyalty_accounts SET points_balance = points_balance + $1, lifetime_points = lifetime_points + $1 WHERE id = $2 RETURNING points_balance', [points, account.id]);
  await client.query('UPDATE loyalty_transactions SET balance_after = $1 WHERE id = $2', [upd.rows[0].points_balance, claim.rows[0].id]);
  if (balanceHook) await balanceHook(client, account.id);
  return { awarded: points, balance: upd.rows[0].points_balance };
}

// ---- the customer's side: identified by the tracking token of one of their orders
const maskPhone = (p) => (p.length > 7 ? `${p.slice(0, 4)}${'•'.repeat(Math.max(p.length - 7, 2))}${p.slice(-3)}` : '•••');
const stampOut = (v) => { const s = dates.stamp(v); return s ? { date: s.date, time: { en: s.time_en, ar: s.time_ar } } : null; };

async function phoneForToken(db, token) {
  if (typeof token !== 'string' || !TOKEN.test(token)) throw httpError(404, 'not_found');
  const row = (await db.query('SELECT phone FROM orders WHERE tracking_token = $1', [token])).rows[0];
  if (!row) throw httpError(404, 'not_found');
  return row.phone;
}
const publicRewards = (cfg, balance) => cfg.rewards.filter((r) => r.active).map((r) => ({ id: r.id, name_ar: r.name_ar, name_en: r.name_en, points_cost: r.points_cost, affordable: balance >= r.points_cost }));

async function customerView(db, token) {
  const cfg = await config(db);
  if (!cfg.enabled) return { enabled: false };
  return viewForPhone(db, cfg, await phoneForToken(db, token), true);
}
// view-only access (the key inside a Wallet card): same data, but no redeeming
async function customerViewForPhone(db, phone) {
  const cfg = await config(db);
  if (!cfg.enabled) return { enabled: false };
  return viewForPhone(db, cfg, phone, false);
}
async function viewForPhone(db, cfg, phone, canRedeem) {
  const account = (await db.query('SELECT * FROM loyalty_accounts WHERE phone = $1', [phone])).rows[0];
  const balance = account ? account.points_balance : 0;
  const history = account ? (await db.query(
    `SELECT t.type, t.points, t.balance_after, t.created_at, o.daily_number, o.order_date, r.reward_name_ar, r.reward_name_en
     FROM loyalty_transactions t LEFT JOIN orders o ON o.id = t.order_id LEFT JOIN loyalty_redemptions r ON r.id = t.redemption_id
     WHERE t.account_id = $1 ORDER BY t.id DESC LIMIT 50`, [account.id])).rows : [];
  const redemptions = account ? (await db.query('SELECT code, reward_name_ar, reward_name_en, points_cost, status, created_at FROM loyalty_redemptions WHERE account_id = $1 ORDER BY id DESC LIMIT 20', [account.id])).rows : [];
  return {
    enabled: true,
    can_redeem: canRedeem,
    phone_masked: maskPhone(phone),
    balance, lifetime: account ? account.lifetime_points : 0, verified: !!(account && account.phone_verified_at),
    require_verified: !!cfg.require_verified_phone,
    rate: { earn_points: cfg.earn_points, per_lbp: cfg.per_lbp },
    rewards: publicRewards(cfg, balance),
    // staff names and the free-text reasons of manual adjustments are never shown to customers
    history: history.map((h) => ({ type: h.type, points: h.points, balance_after: h.balance_after, at: stampOut(h.created_at), order_number: h.daily_number || null, reward: h.reward_name_ar ? { name_ar: h.reward_name_ar, name_en: h.reward_name_en } : null })),
    redemptions: redemptions.map((r) => ({ code: r.code, reward: { name_ar: r.reward_name_ar, name_en: r.reward_name_en }, points_cost: r.points_cost, status: r.status, at: stampOut(r.created_at) })),
  };
}

const redeemShape = S.obj({ token: S.str({ min: 1, max: 100, trim: false }), reward_id: S.str({ min: 1, max: 40 }) });
const newCode = () => `MC-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;

async function redeem(db, raw) {
  const input = S.parse(redeemShape, raw);                         // note: no "points" field exists; the cost comes from the server settings
  const phone = await phoneForToken(db, input.token);
  return db.withTransaction(async (client) => {
    const cfg = await config(client);
    if (!cfg.enabled) throw httpError(409, 'loyalty_disabled');
    const reward = cfg.rewards.find((r) => r.id === input.reward_id && r.active);
    if (!reward) throw httpError(404, 'unknown_reward');
    const account = (await client.query('SELECT * FROM loyalty_accounts WHERE phone = $1', [phone])).rows[0];
    if (!account || account.points_balance < reward.points_cost) throw httpError(409, 'insufficient_points');
    if (cfg.require_verified_phone && !account.phone_verified_at) throw httpError(403, 'phone_not_verified');
    const red = await client.query(
      'INSERT INTO loyalty_redemptions (account_id, reward_id, reward_name_ar, reward_name_en, points_cost, code) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, code',
      [account.id, reward.id, reward.name_ar, reward.name_en, reward.points_cost, newCode()]);
    // atomic: of several simultaneous requests only as many succeed as the balance can pay for
    const balance = await applyChange(client, { account, points: -reward.points_cost, type: 'redeem', redemptionId: red.rows[0].id });
    if (balance === null) throw httpError(409, 'insufficient_points');                  // rolls the redemption row back too
    return { code: red.rows[0].code, balance, reward: { name_ar: reward.name_ar, name_en: reward.name_en }, points_cost: reward.points_cost };
  });
}

// ---- the staff's side (permissions are checked by the router; the checks here are a second line)
const adjustShape = S.obj({ points: S.int({ min: -100000, max: 100000 }), reason: S.str({ min: 3, max: 200 }) });

function requireManage(actor) { if (!can(actor.role, 'loyalty.manage')) throw httpError(403, 'forbidden'); }

async function adjust(db, accountId, raw, actor) {
  requireManage(actor);
  const input = S.parse(adjustShape, raw);
  if (input.points === 0) throw httpError(400, 'validation', { errors: { points: 'must_not_be_zero' } });
  return db.withTransaction(async (client) => {
    const account = (await client.query('SELECT * FROM loyalty_accounts WHERE id = $1', [accountId])).rows[0];
    if (!account) throw httpError(404, 'not_found');
    const balance = await applyChange(client, { account, points: input.points, type: 'adjust', reason: input.reason, actor });
    if (balance === null) throw httpError(409, 'insufficient_points');
    return { balance };
  });
}

async function verifyPhone(db, accountId, actor) {
  requireManage(actor);
  const r = await db.query('UPDATE loyalty_accounts SET phone_verified_at = $1, verified_by = $2 WHERE id = $3 AND phone_verified_at IS NULL RETURNING id', [new Date().toISOString(), actor.id, accountId]);
  if (!r.rows[0] && !(await db.query('SELECT id FROM loyalty_accounts WHERE id = $1', [accountId])).rows[0]) throw httpError(404, 'not_found');
}

const createShape = S.obj({ phone: S.str({ min: 1, max: 30 }), name: S.str({ max: 100, def: '' }) });
async function createAccount(db, raw, actor) {
  requireManage(actor);
  const input = S.parse(createShape, raw);
  const phone = normalizePhone(input.phone);
  if (!phone) throw httpError(400, 'validation', { errors: { phone: 'invalid_phone' } });
  return db.withTransaction(async (client) => getOrCreateAccount(client, phone.e164, input.name));
}

async function handleRedemption(db, id, action, actor) {
  requireManage(actor);
  return db.withTransaction(async (client) => {
    const status = action === 'fulfill' ? 'fulfilled' : 'cancelled';
    // atomic: a request can be handled once only
    const done = await client.query("UPDATE loyalty_redemptions SET status = $1, handled_at = $2, handled_by = $3, handled_name = $4 WHERE id = $5 AND status = 'pending' RETURNING id, account_id, points_cost",
      [status, new Date().toISOString(), actor.id, actor.name, id]);
    if (!done.rows[0]) {
      if (!(await client.query('SELECT id FROM loyalty_redemptions WHERE id = $1', [id])).rows[0]) throw httpError(404, 'not_found');
      throw httpError(409, 'already_handled');
    }
    if (action === 'cancel') {                                      // the points come back exactly once (unique index on the refund row)
      const account = (await client.query('SELECT * FROM loyalty_accounts WHERE id = $1', [done.rows[0].account_id])).rows[0];
      await applyChange(client, { account, points: done.rows[0].points_cost, type: 'refund', redemptionId: id, reason: 'Redemption cancelled', actor });
    }
  });
}

const adminAccount = (a) => ({ id: a.id, phone: a.phone, name: a.name, balance: a.points_balance, lifetime: a.lifetime_points, verified: !!a.phone_verified_at, verified_at: a.phone_verified_at ? stampOut(a.phone_verified_at) : null });

async function searchAccounts(db, q, { wallet = false } = {}) {
  const term = String(q || '').trim();
  if (!term) return [];
  if (wallet && (/^MC-\d{3,}$/i.test(term) || /^[A-Za-z0-9_-]{20,40}$/.test(term))) {          // member number or the QR content of a wallet card
    const r = (await db.query('SELECT a.* FROM wallet_passes p JOIN loyalty_accounts a ON a.id = p.account_id WHERE p.member_code = $1 OR p.barcode_value = $2', [term.toUpperCase(), term])).rows;
    if (r.length) return r.map(adminAccount);
  }
  const phone = normalizePhone(term);
  const rows = phone
    ? (await db.query('SELECT * FROM loyalty_accounts WHERE phone = $1', [phone.e164])).rows
    : (await db.query("SELECT * FROM loyalty_accounts WHERE phone LIKE $1 ESCAPE '\\' OR lower(name) LIKE $2 ESCAPE '\\' ORDER BY id DESC LIMIT 20",
      [`%${term.replace(/[\\%_]/g, '\\$&').replace(/\s+/g, '')}%`, `%${term.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`])).rows;
  return rows.map(adminAccount);
}

async function accountDetail(db, id) {
  const account = (await db.query('SELECT * FROM loyalty_accounts WHERE id = $1', [id])).rows[0];
  if (!account) throw httpError(404, 'not_found');
  const history = (await db.query(
    `SELECT t.id, t.type, t.points, t.balance_after, t.reason, t.actor_name, t.created_at, o.daily_number, o.order_date
     FROM loyalty_transactions t LEFT JOIN orders o ON o.id = t.order_id WHERE t.account_id = $1 ORDER BY t.id DESC LIMIT 200`, [id])).rows;
  const redemptions = (await db.query('SELECT * FROM loyalty_redemptions WHERE account_id = $1 ORDER BY id DESC LIMIT 50', [id])).rows;
  return {
    account: adminAccount(account),
    history: history.map((h) => ({ id: h.id, type: h.type, points: h.points, balance_after: h.balance_after, reason: h.reason, actor_name: h.actor_name, at: stampOut(h.created_at), order_number: h.daily_number || null })),
    redemptions: redemptions.map((r) => ({ id: r.id, code: r.code, reward_name_ar: r.reward_name_ar, reward_name_en: r.reward_name_en, points_cost: r.points_cost, status: r.status, handled_name: r.handled_name, at: stampOut(r.created_at) })),
  };
}

async function pendingRedemptions(db) {
  const rows = (await db.query(
    "SELECT r.*, a.phone, a.name, a.phone_verified_at FROM loyalty_redemptions r JOIN loyalty_accounts a ON a.id = r.account_id WHERE r.status = 'pending' ORDER BY r.id")).rows;
  return rows.map((r) => ({ id: r.id, code: r.code, reward_name_ar: r.reward_name_ar, reward_name_en: r.reward_name_en, points_cost: r.points_cost, phone: r.phone, name: r.name, verified: !!r.phone_verified_at, at: stampOut(r.created_at) }));
}

async function orderIdentity(db, token) {
  if (typeof token !== 'string' || !TOKEN.test(token)) throw httpError(404, 'not_found');
  const row = (await db.query('SELECT phone, customer_name FROM orders WHERE tracking_token = $1', [token])).rows[0];
  if (!row) throw httpError(404, 'not_found');
  return { phone: row.phone, name: row.customer_name };
}

module.exports = { setBalanceHook, getOrCreateAccount, orderIdentity, customerViewForPhone, config, pointsFor, awardForOrder, customerView, redeem, adjust, verifyPhone, createAccount, handleRedemption, searchAccounts, accountDetail, pendingRedemptions, maskPhone };
