'use strict';
const { wrap, errorMiddleware, rateLimit, httpError } = require('./util');
const { createSchemaChecker } = require('./schema');
const { loadAll } = require('./settings');
const { loadMenu } = require('./catalog');
const { evaluateStore } = require('./hours');
const { createOrder } = require('./orders');
const { normalizePhone } = require('./whatsapp');
const { getTracking, rateOrder } = require('./tracking');
const loyalty = require('./loyalty');
const { loadImage } = require('./images');
const { buildSeedMenu } = require('../seed/menu');

function storeView(settings, status, ready, nowDate) {
  const s = settings.store;
  const b = settings.branding;
  const d = settings.delivery;
  return {
    ready,
    name_en: s.name_en, name_ar: s.name_ar, tagline_ar: s.tagline_ar, tagline_en: s.tagline_en,
    address_en: s.address, address_ar: s.address_ar || s.address, phone: s.phone,
    whatsapp_enabled: !!settings.whatsapp.enabled && ready,
    whatsapp_number: (normalizePhone(settings.whatsapp.number) || {}).digits || '',
    social: settings.social,
    hours: settings.opening_hours,
    branding: {
      primary_color: b.primary_color, secondary_color: b.secondary_color, surface_color: b.surface_color,
      page_background: b.page_background, text_on_dark: b.text_on_dark, text_on_primary: b.text_on_primary,
      font_ar: b.font_ar, font_en: b.font_en,
      logo_url: b.logo_image_id ? `/api/images/${b.logo_image_id}` : '/assets/moon-cafe-logo.png',
      hero_image_url: b.hero_image_id ? `/api/images/${b.hero_image_id}` : null,
    },
    content: settings.content,
    promotions: settings.promotions.items.filter((p) => p.active),
    delivery: {
      delivery_enabled: !!d.delivery_enabled, pickup_enabled: !!d.pickup_enabled,
      delivery_fee_lbp: Number(d.delivery_fee_lbp) || 0, min_order_lbp: Number(d.min_order_lbp) || 0,
      note_ar: d.note_ar, note_en: d.note_en,
    },
    status: ready ? status : { ...status, open: false, reason: 'setup', next_open: null },
    server_time: nowDate.toISOString(),
  };
}

function createPublicRouter({ db, config, now = () => new Date() }) {
  const express = require('express');
  const router = express.Router();
  const schema = createSchemaChecker(db);
  const orderLimiter = rateLimit({ windowMs: 60 * 1000, max: 12, key: 'orders' });
  const trackLimiter = rateLimit({ windowMs: 60 * 1000, max: 120, key: 'track' });
  const ratingLimiter = rateLimit({ windowMs: 60 * 1000, max: 10, key: 'rating' });
  const baseUrl = (req) => config.publicBaseUrl || `${req.protocol || 'https'}://${req.get('host') || 'localhost'}`;

  router.get('/store', wrap(async (req, res) => {
    const ready = (await schema()).menu;
    const settings = await loadAll(db);
    const status = evaluateStore(settings.store_status, settings.opening_hours, now());
    res.set('Cache-Control', 'no-cache');
    res.json({ ...storeView(settings, status, ready, now()), loyalty: { enabled: !!settings.loyalty.enabled && (await schema()).loyalty } });
  }));

  router.get('/menu', wrap(async (req, res) => {
    const ready = (await schema()).menu;
    res.set('Cache-Control', 'no-cache');
    res.json({ ready, categories: ready ? await loadMenu(db) : buildSeedMenu() });
  }));

  router.get('/images/:id', wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1 || !(await schema()).menu) throw httpError(404, 'not_found');
    const variant = req.query.v === 'thumb' ? 'thumb' : 'full';
    const etag = `"img-${id}-${variant}"`;
    if (req.get('if-none-match') === etag) return res.status(304).end();
    const img = await loadImage(db, id, variant);
    if (!img) throw httpError(404, 'not_found');
    res.set({ 'Content-Type': img.mime, 'Cache-Control': 'public, max-age=31536000, immutable', ETag: etag, 'X-Content-Type-Options': 'nosniff' });
    return res.send(img.data);
  }));

  router.post('/orders', orderLimiter, wrap(async (req, res) => {
    if (!(await schema()).menu) throw httpError(503, 'not_ready');
    const settings = await loadAll(db);
    const { tracking, reset } = await schema();
    const { internal_id: _internal, ...result } = await createOrder(db, settings, req.body, now(), { tracking, orderTime: reset, baseUrl: baseUrl(req) });   // internal ids never leave the server
    res.status(result.duplicate ? 200 : 201).json(result);
  }));

  // ---- loyalty: the customer is identified ONLY by the secret tracking token of one of their orders; no phone number is ever accepted here
  const loyaltyLimiter = rateLimit({ windowMs: 60 * 1000, max: 40, key: 'loyalty' });
  const redeemLimiter = rateLimit({ windowMs: 60 * 1000, max: 8, key: 'loyalty-redeem' });
  const needLoyalty = wrap(async (req, res, next) => ((await schema()).loyalty ? next() : res.status(404).json({ error: 'not_found' })));
  router.post('/loyalty/me', loyaltyLimiter, needLoyalty, wrap(async (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' });
    res.json(await loyalty.customerView(db, (req.body || {}).token));
  }));
  router.post('/loyalty/redeem', redeemLimiter, needLoyalty, wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.status(201).json(await loyalty.redeem(db, req.body));
  }));

  // ---- customer tracking: the secret token in the link is the only key
  router.get('/track/:token', trackLimiter, wrap(async (req, res) => {
    if (!(await schema()).tracking) throw httpError(404, 'not_found');
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' });
    res.json(await getTracking(db, req.params.token, await loadAll(db)));
  }));
  router.post('/track/:token/rating', ratingLimiter, wrap(async (req, res) => {
    if (!(await schema()).tracking) throw httpError(404, 'not_found');
    await rateOrder(db, req.params.token, req.body);
    res.set('Cache-Control', 'no-store');
    res.status(201).json({ ok: true });
  }));

  router.use(errorMiddleware);
  return router;
}

module.exports = { createPublicRouter, storeView };
