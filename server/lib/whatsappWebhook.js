'use strict';
// WhatsApp Cloud API webhook receiver - PHASE 2, RECEIVE ONLY.
//
//   GET  /webhooks/whatsapp   Meta's verification handshake (hub.mode / hub.verify_token / hub.challenge)
//   POST /webhooks/whatsapp   event notifications (incoming messages, message status updates), signed with X-Hub-Signature-256
//
// This file can NOT send a WhatsApp message: it has no outbound network code, no access token and no API client. It does not register, migrate or
// change any phone number, and it does not touch the WhatsApp Business app or the Meta AI Agent. Until WHATSAPP_VERIFY_TOKEN / WHATSAPP_APP_SECRET are set
// in the environment it is inert (503). It must be mounted BEFORE express.json(): the signature is computed over the raw request bytes.
//
// Privacy: phone numbers, message texts, tokens and signatures are never logged and never stored. Only counts are logged.
const crypto = require('crypto');
const express = require('express');
const { rateLimit } = require('./util');
const { createSchemaChecker } = require('./schema');
const consent = require('./marketing/consent');

const WEBHOOK_PATH = '/webhooks/whatsapp';
const MAX_BODY_BYTES = 3 * 1024 * 1024;                                   // Meta payloads are small; this is a generous ceiling
const STATUSES = new Set(['sent', 'delivered', 'read', 'failed', 'deleted']);
const SYSTEM_ACTOR = { id: 0, name: 'whatsapp-webhook', role: 'super_admin' };

// Exact-match STOP words only (after normalisation), so "please stop by at five" never unsubscribes anyone.
const STOP_WORDS = new Set(['stop', 'unsubscribe', 'stop promotions', 'ايقاف', 'ايقاف الاشتراك', 'ايقاف الرسائل', 'الغاء الاشتراك']);
function normalizeWord(text) {
  return String(text || '').normalize('NFKC').toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي')
    .replace(/[.!?؟،,;:"'«»()\-_*]+/g, ' ').replace(/\s+/g, ' ').trim();
}
function stopKeyword(message) {
  const m = message || {};
  const candidates = [m.text && m.text.body, m.button && m.button.text, m.button && m.button.payload, m.interactive && m.interactive.button_reply && m.interactive.button_reply.title];
  for (const c of candidates) { if (typeof c !== 'string' || c.length > 100) continue; const w = normalizeWord(c); if (STOP_WORDS.has(w)) return w; }
  return null;
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const arr = (v) => (Array.isArray(v) ? v : []);

// timing-safe comparison of two strings of any length
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest(); const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
// X-Hub-Signature-256: "sha256=" + hex(HMAC-SHA256(raw body, app secret))
function verifySignature(raw, header, secret) {
  const m = /^sha256=([0-9a-fA-F]{64})$/.exec(String(header || ''));
  if (!m || !secret || !Buffer.isBuffer(raw)) return false;
  const expected = crypto.createHmac('sha256', secret).update(raw).digest();
  return crypto.timingSafeEqual(expected, Buffer.from(m[1], 'hex'));
}

function readRaw(req, limit = MAX_BODY_BYTES) {
  if (Buffer.isBuffer(req.rawBody)) return req.rawBody.length > limit ? Promise.reject(Object.assign(new Error('too_large'), { status: 413, code: 'too_large' })) : Promise.resolve(req.rawBody);
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0; let done = false;
    req.on('data', (c) => { if (done) return; size += c.length; if (size > limit) { done = true; reject(Object.assign(new Error('too_large'), { status: 413, code: 'too_large' })); return; } chunks.push(c); });
    req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', (e) => { if (!done) { done = true; reject(e); } });
  });
}

function createSeen({ max = 5000, ttlMs = 3600000 } = {}) {                       // Meta retries: the same event can arrive more than once
  const m = new Map();
  return {
    has(key, at) { const exp = m.get(key); if (exp === undefined) return false; if (exp <= at) { m.delete(key); return false; } return true; },
    add(key, at) { m.delete(key); m.set(key, at + ttlMs); if (m.size > max) m.delete(m.keys().next().value); },
  };
}

function createWhatsAppWebhookRouter({ db, env = process.env, now = () => new Date(), logger = console, schemaChecker, limits = {} } = {}) {
  const router = express.Router();
  const cfg = () => ({
    verifyToken: String(env.WHATSAPP_VERIFY_TOKEN || ''), appSecret: String(env.WHATSAPP_APP_SECRET || ''),
    autoOptOut: /^(1|true|yes|on)$/i.test(String(env.WHATSAPP_WEBHOOK_AUTO_OPTOUT || '')),
  });
  const schema = schemaChecker || (db ? createSchemaChecker(db) : null);
  const seen = createSeen();
  const getLimit = rateLimit({ windowMs: 60000, max: limits.get || 120, key: 'wa-webhook-get' });
  const postLimit = rateLimit({ windowMs: 60000, max: limits.post || 1200, key: 'wa-webhook-post' });
  const log = (msg) => logger.log(`[whatsapp-webhook] ${msg}`);
  const warnOnce = (() => { const at = {}; return (key, msg) => { const t = Date.now(); if (!at[key] || t - at[key] > 600000) { at[key] = t; logger.warn(`[whatsapp-webhook] ${msg}`); } }; })();
  let rejected = 0; let lastRejectLog = 0;

  async function recordOptOut(message, word) {                                    // only when WHATSAPP_WEBHOOK_AUTO_OPTOUT is switched on
    if (!db || !schema || !(await schema()).marketing) { warnOnce('no-ledger', 'a STOP word arrived but the marketing tables are not ready (migration 010): nothing recorded'); return 'unavailable'; }
    const at = now();
    try {
      await consent.appendConsent(db, { phone: `+${message.from}`, action: 'opt_out', source: 'whatsapp_message',
        evidence: `Customer sent the STOP word "${word}" on WhatsApp (message ${String(message.id).slice(-8)}) at ${at.toISOString()}` }, SYSTEM_ACTOR, at);
      return 'recorded';
    } catch (e) {
      if (e && e.status === 409) return 'already';                                // already unsubscribed: nothing to do
      if (e && e.status === 400) { warnOnce('bad-phone', 'a STOP word came from a number that could not be normalised: ignored'); return 'ignored'; }
      throw e;                                                                    // a real failure (e.g. the database): answer 500 so Meta retries
    }
  }

  async function onMessage(m, c, out) {
    if (!isObj(m) || typeof m.id !== 'string' || m.id.length > 200 || !/^\d{6,16}$/.test(String(m.from || ''))) { out.ignored += 1; return; }
    out.messages += 1;
    const key = `m:${m.id}`; const at = now().getTime();
    if (seen.has(key, at)) { out.duplicates += 1; return; }
    const word = stopKeyword(m);
    if (word) {
      out.stop_words += 1;
      if (c.autoOptOut && (await recordOptOut(m, word)) === 'recorded') out.opt_outs_recorded += 1;
    }
    seen.add(key, at);                                                            // remembered only after success: a failed attempt is retried by Meta
  }
  function onStatus(s, out) {
    if (!isObj(s) || typeof s.id !== 'string' || s.id.length > 200 || !STATUSES.has(s.status)) { out.ignored += 1; return; }
    const key = `s:${s.id}:${s.status}`; const at = now().getTime();
    if (seen.has(key, at)) { out.duplicates += 1; return; }
    seen.add(key, at);
    out.statuses[s.status] = (out.statuses[s.status] || 0) + 1;
    if (s.status === 'failed') { const code = arr(s.errors).map((e) => (isObj(e) ? e.code : null)).find((x) => Number.isInteger(x)); if (code !== undefined) out.failed_codes.push(code); }
  }
  async function processPayload(payload, c) {
    const out = { messages: 0, statuses: {}, failed_codes: [], stop_words: 0, opt_outs_recorded: 0, duplicates: 0, ignored: 0 };
    if (!isObj(payload) || payload.object !== 'whatsapp_business_account') { out.ignored += 1; return out; }
    for (const entry of arr(payload.entry).slice(0, 100)) {
      for (const change of arr(isObj(entry) ? entry.changes : []).slice(0, 100)) {
        if (!isObj(change) || change.field !== 'messages' || !isObj(change.value)) { out.ignored += 1; continue; }   // other fields are acknowledged and ignored
        for (const m of arr(change.value.messages).slice(0, 500)) await onMessage(m, c, out);
        for (const s of arr(change.value.statuses).slice(0, 500)) onStatus(s, out);
      }
    }
    return out;
  }

  // ---- GET: verification handshake
  router.get('/', getLimit, (req, res) => {
    const c = cfg();
    if (!c.verifyToken) { warnOnce('no-token', 'verification requested but WHATSAPP_VERIFY_TOKEN is not set'); return res.status(503).json({ error: 'not_configured' }); }
    const q = req.query || {}; const hub = isObj(q.hub) ? q.hub : {};
    const mode = q['hub.mode'] !== undefined ? q['hub.mode'] : hub.mode; const token = q['hub.verify_token'] !== undefined ? q['hub.verify_token'] : hub.verify_token; const challenge = q['hub.challenge'] !== undefined ? q['hub.challenge'] : hub.challenge;
    if (mode !== 'subscribe' || typeof token !== 'string' || !safeEqual(token, c.verifyToken)) { log('verification refused (wrong mode or token)'); return res.status(403).json({ error: 'forbidden' }); }
    if (typeof challenge !== 'string' || !/^[0-9A-Za-z_.-]{1,128}$/.test(challenge)) return res.status(400).json({ error: 'bad_challenge' });
    log('verification accepted');
    return res.status(200).set('Content-Type', 'text/plain; charset=utf-8').send(challenge);
  });

  // ---- POST: signed event notifications
  router.post('/', postLimit, async (req, res) => {
    const c = cfg();
    if (!c.appSecret) { warnOnce('no-secret', 'an event arrived but WHATSAPP_APP_SECRET is not set: refused (nothing is accepted unsigned)'); return res.status(503).json({ error: 'not_configured' }); }
    if (req._body) { logger.error('[whatsapp-webhook] the route is mounted AFTER express.json(): the raw body is gone and signatures cannot be verified'); return res.status(500).json({ error: 'misconfigured' }); }
    let raw;
    try { raw = await readRaw(req); } catch (e) { return res.status(e.status || 400).json({ error: e.code || 'bad_request' }); }
    if (!verifySignature(raw, req.get('x-hub-signature-256'), c.appSecret)) {
      rejected += 1; const t = Date.now();
      if (t - lastRejectLog > 60000) { lastRejectLog = t; logger.warn(`[whatsapp-webhook] ${rejected} request(s) refused: missing or invalid signature`); rejected = 0; }
      return res.status(401).json({ error: 'invalid_signature' });
    }
    let payload;
    try { payload = JSON.parse(raw.toString('utf8')); } catch (_) { return res.status(400).json({ error: 'invalid_json' }); }
    try {
      const s = await processPayload(payload, c);
      const st = Object.entries(s.statuses).map(([k, v]) => `${k}:${v}`).join(',') || '-';
      log(`event received: messages=${s.messages} statuses=${st}${s.failed_codes.length ? ` failed_codes=${s.failed_codes.join(',')}` : ''} stop_words=${s.stop_words} opt_outs_recorded=${s.opt_outs_recorded} duplicates=${s.duplicates} ignored=${s.ignored}`);
    } catch (e) {
      logger.error('[whatsapp-webhook] processing failed (Meta will retry):', String((e && e.message) || e).slice(0, 160));
      return res.status(500).json({ error: 'processing_failed' });
    }
    return res.status(200).set('Content-Type', 'text/plain; charset=utf-8').send('OK');
  });

  router.use((_req, res) => res.status(405).set('Allow', 'GET, POST').json({ error: 'method_not_allowed' }));
  return router;
}

module.exports = { createWhatsAppWebhookRouter, verifySignature, stopKeyword, normalizeWord, readRaw, safeEqual, WEBHOOK_PATH, MAX_BODY_BYTES };
