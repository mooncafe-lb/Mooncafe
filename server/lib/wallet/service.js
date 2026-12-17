'use strict';
// Google Wallet card service: one card per loyalty account, kept in step with the balance.
//  * the card is created when the customer taps "Add to Google Wallet" (the link is made only for the owner of an order)
//  * whenever a balance changes, the loyalty code marks the card "dirty" in the same transaction; a background run then tells Google
//    (so a slow or failing Google never slows down or breaks an order, a redemption or a manual change, and nothing is lost on a restart)
const crypto = require('crypto');
const { loadAll } = require('../settings');
const { createSchemaChecker } = require('../schema');
const { httpError } = require('../util');
const loyalty = require('../loyalty');
const { loadCredentials, publicSummary } = require('./config');
const { createGoogleClient, WalletError } = require('./google');
const card = require('./card');

const iso = (d) => d.toISOString();
const clean = (e) => String((e && e.message) || e).replace(/\s+/g, ' ').slice(0, 300);        // never contains credentials: Google's own message only

function createWallet({ db, config, env = process.env, fetchImpl, clock = () => new Date(), schemaChecker, creds }) {
  const schema = schemaChecker || createSchemaChecker(db);
  const credentials = creds || loadCredentials(env);
  let google = null; let classReady = false;
  const g = () => { if (!google) google = createGoogleClient({ creds: credentials, fetchImpl, now: () => clock().getTime() }); return google; };

  async function context() {
    const settings = await loadAll(db);
    const wallet = settings.wallet;
    const base = String(config.publicBaseUrl || wallet.site_url).replace(/\/+$/, '');
    return { settings, wallet, base, logoUrl: wallet.logo_image_id ? `${base}/api/images/${wallet.logo_image_id}` : `${base}/assets/icon-512.png` };
  }

  // Is the whole feature usable right now? (database tables, credentials, programme on, Google Wallet switched on)
  async function available() {
    const s = await schema();
    if (!s.loyalty || !s.wallet) return { ok: false, reason: 'database_not_ready' };
    if (!credentials.configured) return { ok: false, reason: 'not_configured' };
    const { settings, wallet } = await context();
    if (!settings.loyalty.enabled) return { ok: false, reason: 'loyalty_off' };
    if (!wallet.google_enabled) return { ok: false, reason: 'wallet_off' };
    return { ok: true };
  }

  // ---- the view-only key inside the card's link: it can show the points, nothing else
  const keyMac = (suffix) => crypto.createHmac('sha256', config.sessionSecret).update(`wallet-view:${suffix}`).digest('base64url').slice(0, 32);
  const walletKey = (pass) => `${pass.object_suffix}.${keyMac(pass.object_suffix)}`;
  async function accountForKey(key) {
    if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{10,60}\.[A-Za-z0-9_-]{32}$/.test(key)) return null;
    const [suffix, mac] = key.split('.');
    const expected = Buffer.from(keyMac(suffix)); const given = Buffer.from(mac);
    if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
    if (!(await schema()).wallet) return null;
    const row = (await db.query('SELECT a.phone FROM wallet_passes p JOIN loyalty_accounts a ON a.id = p.account_id WHERE p.object_suffix = $1', [suffix])).rows[0];
    return row || null;
  }

  async function ensurePass(accountId) {
    await db.query('INSERT INTO wallet_passes (account_id, member_code, object_suffix, barcode_value) VALUES ($1,$2,$3,$4) ON CONFLICT (account_id) DO NOTHING',
      [accountId, card.memberCode(accountId), crypto.randomBytes(16).toString('base64url'), crypto.randomBytes(18).toString('base64url')]);
    return (await db.query('SELECT * FROM wallet_passes WHERE account_id = $1', [accountId])).rows[0];
  }

  async function ensureClass() {
    if (classReady) return;
    const { wallet, base, logoUrl } = await context();
    await g().upsertClass(card.buildClass({ wallet, creds: credentials, base, logoUrl }));
    classReady = true;
  }
  async function syncClass() {
    if (!credentials.configured) throw new WalletError(0, 'not_configured', `Google Wallet credentials are not configured (${credentials.problem})`);
    classReady = false;
    const { wallet, base, logoUrl } = await context();
    const result = await g().upsertClass(card.buildClass({ wallet, creds: credentials, base, logoUrl }));
    classReady = true;
    console.log(`[wallet] card design synced with Google (${result})`);
    return { ok: true, result };
  }

  // ---- the "Add to Google Wallet" link for the owner of an order
  async function saveLink(token) {
    const a = await available();
    if (!a.ok) throw httpError(404, 'wallet_unavailable', { reason: a.reason });
    const who = await loyalty.orderIdentity(db, token);
    const account = await db.withTransaction((c) => loyalty.getOrCreateAccount(c, who.phone, who.name));
    const pass = await ensurePass(account.id);
    try {
      await syncPass(pass.id, { throwOnError: true });
    } catch (e) {
      console.error('[wallet] could not create the card:', clean(e));
      throw httpError(502, 'wallet_failed');
    }
    const { base } = await context();
    return { url: g().saveUrl(`${credentials.issuerId}.${pass.object_suffix}`, base) };
  }

  // ---- telling Google the current state of one card
  async function syncPass(passId, { throwOnError = false } = {}) {
    const row = (await db.query('SELECT p.*, a.points_balance, a.name AS account_name FROM wallet_passes p JOIN loyalty_accounts a ON a.id = p.account_id WHERE p.id = $1', [passId])).rows[0];
    if (!row) return { skipped: true };
    const ctx = await context(); const cfg = await loyalty.config(db);
    const account = { points_balance: row.points_balance, name: row.account_name };
    const object = card.buildObject({ account, pass: row, wallet: ctx.wallet, rewards: cfg.rewards, creds: credentials, base: ctx.base, walletKey: walletKey(row) });
    try {
      await ensureClass();
      await g().upsertObject(object, card.dynamicFields({ account, wallet: ctx.wallet, rewards: cfg.rewards }));
      // stays "dirty" if the balance moved while we were talking to Google
      await db.query(
        `UPDATE wallet_passes SET last_synced_at = $1, last_synced_balance = $2, error_count = 0, last_error = '', next_attempt_at = NULL, object_created_at = COALESCE(object_created_at, $1),
           dirty = CASE WHEN (SELECT points_balance FROM loyalty_accounts WHERE id = wallet_passes.account_id) = $2 THEN false ELSE true END WHERE id = $3`,
        [iso(clock()), row.points_balance, row.id]);
      return { synced: true };
    } catch (e) {
      const failures = row.error_count + 1;
      const delay = Math.min(30 * 2 ** (failures - 1), 3600);                                 // 30 s, 1 min, 2 min ... at most 1 hour
      await db.query('UPDATE wallet_passes SET error_count = $1, last_error = $2, next_attempt_at = $3, dirty = true WHERE id = $4', [failures, clean(e), iso(new Date(clock().getTime() + delay * 1000)), row.id]);
      if (e instanceof WalletError && e.code === 'google_error' && e.status === 404) classReady = false;
      if (throwOnError) throw e;
      return { failed: true };
    }
  }

  async function syncDirty(limit = 20) {
    const rows = (await db.query('SELECT id FROM wallet_passes WHERE dirty = true AND (next_attempt_at IS NULL OR next_attempt_at <= $1) ORDER BY id LIMIT $2', [iso(clock()), limit])).rows;
    const out = { synced: 0, failed: 0 };
    for (const r of rows) { const res = await syncPass(r.id); if (res.synced) out.synced += 1; else if (res.failed) out.failed += 1; }
    return out;
  }
  const markAllDirty = async () => { await db.query('UPDATE wallet_passes SET dirty = true, next_attempt_at = NULL'); };

  // ---- for the dashboard: facts only, never secrets
  async function status() {
    const s = await schema(); const { wallet, base } = await context();
    const out = {
      database: { loyalty: s.loyalty, wallet: s.wallet }, credentials: publicSummary(credentials), google_enabled: wallet.google_enabled, base_url: base,
      nearby: { enabled: wallet.nearby_enabled, latitude: wallet.latitude, longitude: wallet.longitude }, available: (await available()),
    };
    if (s.wallet) {
      const c = (await db.query('SELECT count(*) AS passes, SUM(CASE WHEN dirty THEN 1 ELSE 0 END) AS dirty, SUM(CASE WHEN error_count > 0 THEN 1 ELSE 0 END) AS failing FROM wallet_passes')).rows[0];
      out.passes = { total: Number(c.passes), waiting: Number(c.dirty || 0), failing: Number(c.failing || 0) };
      const e = (await db.query("SELECT last_error FROM wallet_passes WHERE error_count > 0 ORDER BY id DESC LIMIT 1")).rows[0];
      out.recent_error = e ? e.last_error : '';
    }
    return out;
  }

  // A real round trip to Google, step by step. The answer always says which step failed, with Google's own HTTP status and message.
  async function checkConnection() {
    const out = (o) => {
      console.log(`[wallet] check connection: ${o.state}${o.http_status ? ` (HTTP ${o.http_status})` : ''}${o.google_message ? ` - ${o.google_message}` : o.problem ? ` - ${o.problem}` : o.message ? ` - ${o.message}` : ''}`);
      return o;
    };
    const googleMessage = (r) => String((r.body && r.body.error && r.body.error.message) || '').slice(0, 200);
    if (!credentials.configured) return out({ ok: false, state: 'no_credentials', problem: credentials.problem, steps: { key: false, issuer: null, class: null } });
    const steps = { key: false, issuer: null, class: null };
    try {
      const issuer = await g().listClasses(credentials.issuerId);                                   // step 1 gets the access token (proves the key), step 2 is the first API call
      steps.key = true;
      if (issuer.status === 401 || issuer.status === 403) return out({ ok: false, state: 'not_allowed', http_status: issuer.status, google_message: googleMessage(issuer), steps });
      if (issuer.status === 200) steps.issuer = true;
      else if (issuer.status >= 500 || issuer.status === 400) return out({ ok: false, state: 'google_error', http_status: issuer.status, google_message: googleMessage(issuer), steps });
      const cls = await g().getClass(credentials.classId);
      if (cls.status === 200) { steps.class = true; return out({ ok: true, state: 'class_exists', http_status: 200, steps }); }
      if (cls.status === 404) { steps.class = false; return out({ ok: true, state: 'class_missing', http_status: 404, steps }); }            // credentials work; the class is created on the first sync
      if (cls.status === 401 || cls.status === 403) return out({ ok: false, state: 'not_allowed', http_status: cls.status, google_message: googleMessage(cls), steps });
      return out({ ok: false, state: 'google_error', http_status: cls.status, google_message: googleMessage(cls), steps });
    } catch (e) {
      if (e.code === 'token_failed') return out({ ok: false, state: 'token_failed', http_status: e.status || 0, message: clean(e), steps });
      return out({ ok: false, state: 'error', message: clean(e), steps });                           // e.g. the server could not reach Google at all
    }
  }

  return { schema, available, accountForKey, walletKey, ensurePass, saveLink, syncPass, syncDirty, markAllDirty, syncClass, status, checkConnection, credentials: publicSummary(credentials) };
}

module.exports = { createWallet };
