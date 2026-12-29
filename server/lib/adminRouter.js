'use strict';
const { wrap, errorMiddleware, rateLimit, httpError } = require('./util');
const { createSchemaChecker } = require('./schema');
const auth = require('./auth');
const svc = require('./adminService');
const settingsLib = require('./settings');
const orders = require('./orders');
const { saveImage } = require('./images');
const users = require('./users');
const staff = require('./staff');
const reset = require('./passwordReset');
const loyalty = require('./loyalty');
const { walletFor } = require('./wallet/worker');
const { marketingFor } = require('./marketing/worker');
const { can } = require('./permissions');

const toId = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw httpError(404, 'not_found');
  return n;
};

function createAdminRouter({ db, config, now = () => new Date(), wallet, marketing }) {
  const walletSvc = wallet || walletFor(db, config);
  const marketingSvc = marketing || marketingFor(db);
  const express = require('express');
  const router = express.Router();
  const schema = createSchemaChecker(db);
  const guard = auth.requireAdmin(db, config, now);
  const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, key: 'admin-login' });
  const setupLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 10, key: 'admin-setup' });
  const recoverLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 5, key: 'admin-recover' });
  const resetLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, key: 'admin-reset' });

  const needReady = wrap(async (req, res, next) => {
    const s = await schema();
    if (!s.admin || !s.menu || !s.staff) return res.status(503).json({ error: 'not_ready', menu: s.menu, admin: s.admin, staff: s.staff });
    return next();
  });
  // permission check; the role comes from the database session, never from the browser
  const need = (permission) => (req, res, next) => (can(req.admin.role, permission) ? next() : res.status(403).json({ error: 'forbidden' }));

  // ---- public part: tells the admin page which screen to show
  router.get('/session', wrap(async (req, res) => {
    const s = await schema();
    if (!s.admin || !s.menu || !s.staff) return res.json({ ready: false, menu: s.menu, admin: s.admin, staff: s.staff });
    const admin = await auth.sessionAdmin(db, config, req.cookies && req.cookies[auth.COOKIE], now());
    const none = (await auth.adminCount(db)) === 0;
    return res.json({
      ready: true, admin, setup_available: none && !!config.setupToken, setup_token_missing: none && !config.setupToken,
      reset_ready: s.reset, recovery_configured: reset.recoveryEnabled(config),
    });
  }));

  router.post('/setup', setupLimiter, needReady, wrap(async (req, res) => {
    if (!auth.checkCsrf(req)) throw httpError(403, 'csrf');
    const admin = await auth.setupFirstAdmin(db, config, req.body);
    res.status(201).json({ ok: true, email: admin.email });
  }));

  router.post('/login', loginLimiter, needReady, wrap(async (req, res) => {
    if (!auth.checkCsrf(req)) throw httpError(403, 'csrf');
    const r = await auth.login(db, config, req.body, { ip: req.ip, ua: req.get('user-agent') }, now());
    res.cookie(auth.COOKIE, r.token, auth.cookieOptions(config, r.maxAge));
    res.json({ ok: true, admin: r.admin });
  }));

  // ---- forgotten password (no e-mail): recovery key or a one-time link made by an administrator
  const needReset = wrap(async (req, res, next) => {
    const s = await schema();
    if (!s.admin || !s.reset) return res.status(503).json({ error: 'not_ready', reset: s.reset });
    return next();
  });
  router.post('/password/recover', recoverLimiter, needReset, wrap(async (req, res) => {
    if (!auth.checkCsrf(req)) throw httpError(403, 'csrf');
    res.set('Cache-Control', 'no-store');
    res.json(await reset.recover(db, config, req.body, now()));
  }));
  router.post('/password/check', resetLimiter, needReset, wrap(async (req, res) => {
    if (!auth.checkCsrf(req)) throw httpError(403, 'csrf');
    await reset.checkToken(db, config, (req.body || {}).token, now());
    res.json({ ok: true });
  }));
  router.post('/password/reset', resetLimiter, needReset, wrap(async (req, res) => {
    if (!auth.checkCsrf(req)) throw httpError(403, 'csrf');
    await reset.resetWithToken(db, config, req.body, now());
    res.clearCookie(auth.COOKIE, { path: '/' });
    res.json({ ok: true });
  }));

  router.post('/logout', wrap(async (req, res) => {
    if (!auth.checkCsrf(req)) throw httpError(403, 'csrf');
    if ((await schema()).admin) await auth.logout(db, config, req.cookies && req.cookies[auth.COOKIE]);
    res.clearCookie(auth.COOKIE, { path: '/' });
    res.json({ ok: true });
  }));

  // ---- everything below needs a valid admin session
  router.use(needReady, guard);

  router.get('/bootstrap', wrap(async (req, res) => { const { tracking } = await schema(); res.json(await svc.bootstrap(db, req.admin, { tracking, loyalty: (await schema()).loyalty, marketing: (await schema()).marketing })); }));

  router.post('/categories/reorder', need('menu.manage'), wrap(async (req, res) => { await svc.reorder(db, 'categories', req.body); res.json({ ok: true }); }));
  router.post('/categories', need('menu.manage'), wrap(async (req, res) => res.status(201).json(await svc.createCategory(db, req.body))));
  router.put('/categories/:id', need('menu.manage'), wrap(async (req, res) => { await svc.updateCategory(db, toId(req.params.id), req.body); res.json({ ok: true }); }));
  router.delete('/categories/:id', need('menu.manage'), wrap(async (req, res) => {
    await svc.deleteCategory(db, toId(req.params.id), req.query.force === '1');
    res.json({ ok: true });
  }));

  router.post('/products/reorder', need('menu.manage'), wrap(async (req, res) => { await svc.reorder(db, 'products', req.body); res.json({ ok: true }); }));
  router.post('/products', need('menu.manage'), wrap(async (req, res) => res.status(201).json(await svc.createProduct(db, req.body))));
  router.put('/products/:id', need('menu.manage'), wrap(async (req, res) => { await svc.updateProduct(db, toId(req.params.id), req.body); res.json({ ok: true }); }));
  router.delete('/products/:id', need('menu.manage'), wrap(async (req, res) => { await svc.deleteProduct(db, toId(req.params.id)); res.json({ ok: true }); }));

  router.put('/settings/:key', need('settings.manage'), wrap(async (req, res) => {
    if (req.params.key === 'marketing') throw httpError(400, 'use_marketing_settings');          // marketing settings are changed through the audited marketing route
    const saved = await settingsLib.save(db, req.params.key, req.body);
    res.json({ ok: true, value: saved });
  }));

  router.get('/orders', need('orders.view'), wrap(async (req, res) => {
    const status = orders.ORDER_STATUSES.includes(req.query.status) ? req.query.status : undefined;
    const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 100);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const a = req.query.assigned;
    const assigned = a === 'me' ? req.admin.id : a === 'none' ? 'none' : (Number.isInteger(Number(a)) && Number(a) > 0 ? Number(a) : undefined);
    const { tracking } = await schema();
    res.json(await orders.listOrders(db, { status, assigned, q: String(req.query.q || '').slice(0, 80), date: req.query.date, limit, offset, tracking }));
  }));
  router.get('/orders/:id', need('orders.view'), wrap(async (req, res) => res.json(await orders.getOrder(db, toId(req.params.id)))));
  router.post('/orders/:id/claim', need('orders.claim'), wrap(async (req, res) => res.json({ ok: true, ...(await orders.claimOrder(db, toId(req.params.id), req.admin)) })));
  router.post('/orders/:id/release', wrap(async (req, res) => { await orders.releaseOrder(db, toId(req.params.id), req.admin); res.json({ ok: true }); }));
  router.post('/orders/:id/assign', need('orders.assign'), wrap(async (req, res) => {
    const target = Number((req.body || {}).admin_id);
    if (!Number.isInteger(target) || target < 1) throw httpError(400, 'validation', { errors: { admin_id: 'required' } });
    await orders.assignOrder(db, toId(req.params.id), target, req.admin);
    res.json({ ok: true });
  }));
  router.put('/orders/:id/status', wrap(async (req, res) => {
    const body = req.body || {};
    await orders.updateOrderStatus(db, toId(req.params.id), body.status, body.note, req.admin, { loyalty: (await schema()).loyalty });
    res.json({ ok: true });
  }));

  // ---- users and staff
  router.get('/users', need('users.view'), wrap(async (req, res) => res.json({ users: await users.listUsers(db) })));
  router.post('/users', wrap(async (req, res) => res.status(201).json(await users.createUser(db, req.admin, req.body))));
  router.put('/users/:id', wrap(async (req, res) => { await users.updateUser(db, req.admin, toId(req.params.id), req.body); res.json({ ok: true }); }));
  router.delete('/users/:id', wrap(async (req, res) => { await users.deleteUser(db, req.admin, toId(req.params.id)); res.json({ ok: true }); }));
  router.post('/users/:id/reset-link', wrap(async (req, res) => {
    if (!(await schema()).reset) throw httpError(503, 'not_ready');
    const issued = await reset.createLink(db, config, req.admin, toId(req.params.id), now());
    res.set('Cache-Control', 'no-store');
    res.status(201).json({ ...issued, path: `/admin/#/reset/${issued.token}` });
  }));
  // ---- loyalty program (customer data: only roles with loyalty.view / loyalty.manage; settings stay Super Admin only)
  const needLoyalty = wrap(async (req, res, next) => ((await schema()).loyalty ? next() : res.status(503).json({ error: 'not_ready', loyalty: false })));
  router.get('/loyalty/accounts', need('loyalty.view'), needLoyalty, wrap(async (req, res) => res.json({ accounts: await loyalty.searchAccounts(db, String(req.query.q || '').slice(0, 60), { wallet: (await schema()).wallet }) })));
  router.post('/loyalty/accounts', need('loyalty.manage'), needLoyalty, wrap(async (req, res) => res.status(201).json({ id: (await loyalty.createAccount(db, req.body, req.admin)).id })));
  router.get('/loyalty/accounts/:id', need('loyalty.view'), needLoyalty, wrap(async (req, res) => res.json(await loyalty.accountDetail(db, toId(req.params.id)))));
  router.post('/loyalty/accounts/:id/adjust', need('loyalty.manage'), needLoyalty, wrap(async (req, res) => res.json(await loyalty.adjust(db, toId(req.params.id), req.body, req.admin))));
  router.post('/loyalty/accounts/:id/verify', need('loyalty.manage'), needLoyalty, wrap(async (req, res) => { await loyalty.verifyPhone(db, toId(req.params.id), req.admin); res.json({ ok: true }); }));
  router.get('/loyalty/redemptions', need('loyalty.view'), needLoyalty, wrap(async (req, res) => res.json({ redemptions: await loyalty.pendingRedemptions(db) })));
  router.post('/loyalty/redemptions/:id/:action', need('loyalty.manage'), needLoyalty, wrap(async (req, res) => {
    if (!['fulfill', 'cancel'].includes(req.params.action)) throw httpError(404, 'not_found');
    await loyalty.handleRedemption(db, toId(req.params.id), req.params.action, req.admin); res.json({ ok: true });
  }));
  // ---- Marketing, PHASE 1: customer directory, consent ledger, segments, SIMULATED campaigns. Nothing here can send a real message.
  //      Super Admin: everything. Manager: view the directory/segments/reports + record an opt-out. Staff: nothing.
  const needMarketing = wrap(async (req, res, next) => ((await schema()).marketing ? next() : res.status(503).json({ error: 'not_ready', marketing: false })));
  const mk = (perm, handler, { ready = true } = {}) => [need(perm), ...(ready ? [needMarketing] : []), wrap(async (req, res) => { res.set('Cache-Control', 'no-store'); await handler(req, res); })];
  router.get('/marketing/status', ...mk('marketing.view', async (req, res) => {
    const s = await schema();
    res.json({ ready: s.marketing, simulated: true, settings: s.marketing ? await marketingSvc.settings() : null });
  }, { ready: false }));
  router.get('/marketing/segments', ...mk('marketing.view', async (req, res) => res.json({ simulated: true, segments: await marketingSvc.segmentCounts() })));
  router.post('/marketing/customers/list', ...mk('marketing.view', async (req, res) => res.json(await marketingSvc.listCustomers(req.body || {}))));     // POST: a phone number typed in the search box never goes into a URL
  router.get('/marketing/customers/:ref', ...mk('marketing.view', async (req, res) => res.json(await marketingSvc.customerCard(req.params.ref))));
  router.post('/marketing/consents', ...mk('marketing.optout', async (req, res) => res.status(201).json(await marketingSvc.recordConsent(req.body, req.admin))));
  router.get('/marketing/consents/verify', ...mk('marketing.manage', async (req, res) => res.json(await marketingSvc.verifyConsentChain(req.admin))));
  router.get('/marketing/campaigns', ...mk('marketing.view', async (req, res) => res.json({ simulated: true, campaigns: await marketingSvc.campaigns.list() })));
  router.get('/marketing/campaigns/:id', ...mk('marketing.view', async (req, res) => res.json(await marketingSvc.campaigns.get(toId(req.params.id), req.query.page))));
  router.post('/marketing/campaigns', ...mk('marketing.manage', async (req, res) => res.status(201).json({ id: await marketingSvc.campaigns.create(req.body, req.admin) })));
  router.put('/marketing/campaigns/:id', ...mk('marketing.manage', async (req, res) => { await marketingSvc.campaigns.update(toId(req.params.id), req.body, req.admin); res.json({ ok: true }); }));
  router.post('/marketing/preview', ...mk('marketing.manage', async (req, res) => res.json(await marketingSvc.campaigns.preview(req.body))));
  router.post('/marketing/campaigns/:id/confirm', ...mk('marketing.manage', async (req, res) => res.json(await marketingSvc.campaigns.confirm(toId(req.params.id), req.body, req.admin))));
  router.post('/marketing/campaigns/:id/cancel', ...mk('marketing.manage', async (req, res) => { await marketingSvc.campaigns.cancel(toId(req.params.id), req.admin); res.json({ ok: true }); }));
  router.get('/marketing/settings', ...mk('marketing.view', async (req, res) => res.json({ settings: await marketingSvc.settings() })));
  router.put('/marketing/settings', ...mk('marketing.manage', async (req, res) => res.json({ settings: await marketingSvc.saveSettings(req.body, req.admin) })));
  router.get('/marketing/audit', ...mk('marketing.manage', async (req, res) => res.json({ audit: await marketingSvc.audit(100) })));

  // ---- Google Wallet (Super Admin only). Facts only: no credential value is ever returned.
  router.get('/wallet/status', need('settings.manage'), wrap(async (req, res) => res.json(await walletSvc.status())));
  router.post('/wallet/check', need('settings.manage'), wrap(async (req, res) => {
    console.log(`[wallet] admin ${req.admin.id} requested "check connection"`);
    res.set('Cache-Control', 'no-store');
    res.json(await walletSvc.checkConnection());
  }));
  // The answer to these two actions is always HTTP 200 with {ok, ...}: a failure at Google is a RESULT to show, not a server crash,
  // and proxies in front of the site cannot replace it with their own error page.
  router.post('/wallet/sync-class', need('settings.manage'), wrap(async (req, res) => {
    console.log(`[wallet] admin ${req.admin.id} requested "sync card design"`);
    res.set('Cache-Control', 'no-store');
    try { res.json(await walletSvc.syncClass()); } catch (e) {
      const message = String(e.message || e).replace(/\s+/g, ' ').slice(0, 300);
      console.error(`[wallet] card design sync failed (HTTP ${e.status || 0}, ${e.code || 'error'}): ${message}`);
      res.json({ ok: false, error: e.code === 'not_configured' ? 'not_configured' : 'wallet_failed', http_status: e.status || 0, code: e.code || 'error', message });
    }
  }));
  router.post('/wallet/refresh-all', need('settings.manage'), wrap(async (req, res) => {
    console.log(`[wallet] admin ${req.admin.id} requested "refresh all cards"`);
    if (!(await schema()).wallet) throw httpError(503, 'not_ready');
    await walletSvc.markAllDirty(); res.json({ ok: true });
  }));
  router.get('/staff', need('staff.view'), wrap(async (req, res) => res.json(await staff.staffDashboard(db, { tracking: (await schema()).tracking }))));
  router.get('/staff/:id/history', need('staff.view'), wrap(async (req, res) => res.json(await staff.staffHistory(db, toId(req.params.id), { tracking: (await schema()).tracking }))));

  // image upload: the browser sends the raw file as the request body
  router.post('/images', need('menu.manage'), express.raw({ type: ['image/*', 'application/octet-stream'], limit: '16mb' }), wrap(async (req, res) => {
    const kind = req.query.kind === 'logo' ? 'logo' : 'photo';
    try {
      const saved = await saveImage(db, req.body, { kind, name: req.query.name || '' });
      res.status(201).json({ ...saved, url: `/api/images/${saved.id}`, thumb_url: `/api/images/${saved.id}?v=thumb` });
    } catch (err) {
      console.error(`[images] upload rejected: ${err.code || err.message} (type ${req.get('content-type') || '?'}, ${Buffer.isBuffer(req.body) ? req.body.length : 0} bytes)`);
      throw err;
    }
  }));

  router.post('/change-password', wrap(async (req, res) => {
    await auth.changePassword(db, config, req.admin.id, req.body, req.sessionToken);
    res.json({ ok: true });
  }));

  router.use(errorMiddleware);
  return router;
}

module.exports = { createAdminRouter };
