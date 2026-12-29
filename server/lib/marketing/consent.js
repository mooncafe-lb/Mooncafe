'use strict';
// The marketing consent ledger. APPEND-ONLY: the database refuses UPDATE / DELETE / TRUNCATE, and every row carries the hash of the
// previous one (a chain) so that a change made behind the triggers' back can be detected with verifyChain().
// Placing an order NEVER creates a consent. Phase 1 accepts an opt-in only when a Super Admin records it WITH evidence of the
// customer's own WhatsApp message (the number that wrote to the cafe is the proof of who owns it).
const crypto = require('crypto');
const S = require('../validate');
const { httpError, isUniqueViolation } = require('../util');
const { normalizePhone } = require('../whatsapp');
const { can } = require('../permissions');
const dates = require('../dates');
const { maskPhone } = require('./mask');
const { logAudit } = require('./audit');

const GENESIS = 'GENESIS';
const iso = (v) => new Date(v).toISOString();
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const hashRow = (r) => sha([r.prev_hash, r.phone, r.action, r.source, r.wording_version, r.evidence, r.recorded_by, r.recorded_by_name, iso(r.created_at)].join('\u001f'));

const shape = S.obj({
  phone: S.str({ min: 3, max: 30 }),
  action: S.str({ min: 1, max: 10, pattern: /^(opt_in|opt_out)$/ }),
  source: S.str({ min: 1, max: 20, pattern: /^(whatsapp_message|in_person|other)$/, def: 'whatsapp_message' }),
  evidence: S.str({ max: 500, def: '' }),
  wording_version: S.str({ max: 40, def: '' }),
});

async function consentState(db, phone) {
  const r = (await db.query('SELECT action FROM marketing_consents WHERE phone = $1 ORDER BY id DESC LIMIT 1', [phone])).rows[0];
  return r ? r.action : 'none';
}

async function appendConsent(db, raw, actor, now = new Date()) {
  const input = S.parse(shape, raw);
  const phone = normalizePhone(input.phone);
  if (!phone) throw httpError(400, 'validation', { errors: { phone: 'invalid_phone' } });
  const isIn = input.action === 'opt_in';
  // roles: opt-in = Super Admin only; opt-out = Super Admin and Manager
  if (!(isIn ? can(actor.role, 'marketing.manage') : can(actor.role, 'marketing.optout'))) throw httpError(403, 'forbidden');
  if (isIn && input.source !== 'whatsapp_message') throw httpError(400, 'validation', { errors: { source: 'opt_in_requires_whatsapp_message' } });
  let evidence = input.evidence.trim();
  if (!isIn && evidence.length < 10) evidence = `Opt-out recorded from the dashboard by ${actor.name}`.slice(0, 500);     // stopping messages never needs an argument
  if (evidence.length < 10) throw httpError(400, 'validation', { errors: { evidence: 'required_min_10' } });

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const row = await db.withTransaction(async (client) => {
        const state = (await client.query('SELECT action FROM marketing_consents WHERE phone = $1 ORDER BY id DESC LIMIT 1', [phone.e164])).rows[0];
        if (state && state.action === input.action) throw httpError(409, isIn ? 'already_opted_in' : 'already_opted_out');
        const last = (await client.query('SELECT row_hash FROM marketing_consents ORDER BY id DESC LIMIT 1')).rows[0];
        const rec = { prev_hash: last ? last.row_hash : GENESIS, phone: phone.e164, action: input.action, source: input.source, wording_version: input.wording_version,
          evidence, recorded_by: actor.id, recorded_by_name: String(actor.name || '').slice(0, 100), created_at: iso(now) };
        const ins = await client.query(
          'INSERT INTO marketing_consents (phone, action, source, wording_version, evidence, recorded_by, recorded_by_name, prev_hash, row_hash, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id',
          [rec.phone, rec.action, rec.source, rec.wording_version, rec.evidence, rec.recorded_by, rec.recorded_by_name, rec.prev_hash, hashRow(rec), rec.created_at]);
        await logAudit(client, actor, isIn ? 'consent_opt_in' : 'consent_opt_out', null, `${maskPhone(rec.phone)} via ${rec.source}`);
        return { id: ins.rows[0].id, created_at: rec.created_at };
      });
      return { id: row.id, phone_masked: maskPhone(phone.e164), action: input.action, at: dates.stamp(row.created_at) };
    } catch (e) { if (!isUniqueViolation(e)) throw e; }                              // another writer extended the chain first: take the new last row and try again
  }
  throw httpError(503, 'ledger_busy');
}

async function history(db, phone, limit = 50) {
  const rows = (await db.query('SELECT id, action, source, wording_version, evidence, recorded_by_name, created_at FROM marketing_consents WHERE phone = $1 ORDER BY id DESC LIMIT $2', [phone, limit])).rows;
  return rows.map((r) => ({ id: r.id, action: r.action, source: r.source, wording_version: r.wording_version, evidence: r.evidence, recorded_by: r.recorded_by_name, at: dates.stamp(r.created_at) }));
}

// Walks the whole chain: any edited, deleted or inserted-in-the-middle row shows up here.
async function verifyChain(db) {
  const rows = (await db.query('SELECT * FROM marketing_consents ORDER BY id')).rows;
  let prev = GENESIS;
  for (const r of rows) {
    if (r.prev_hash !== prev) return { ok: false, count: rows.length, broken_at: r.id, reason: 'chain_link_broken' };
    if (hashRow(r) !== r.row_hash) return { ok: false, count: rows.length, broken_at: r.id, reason: 'row_changed' };
    prev = r.row_hash;
  }
  return { ok: true, count: rows.length };
}

module.exports = { appendConsent, consentState, history, verifyChain, hashRow, GENESIS };
