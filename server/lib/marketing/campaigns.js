'use strict';
// Campaigns - PHASE 1 IS SIMULATION ONLY. Nothing in this file (or anywhere in server/lib/marketing) can reach WhatsApp, Meta or any network:
// a "send" is a row changing from queued to simulated_sent / simulated_failed / skipped. Consent is re-checked for every single recipient.
const crypto = require('crypto');
const S = require('../validate');
const { httpError } = require('../util');
const dates = require('../dates');
const { maskPhone } = require('./mask');
const { logAudit } = require('./audit');
const { consentState } = require('./consent');
const { segmentClause, tooSoonClause, countSegment, sampleRecipients, SEGMENT_KEYS } = require('./segments');

const SYSTEM = { id: 0, name: 'system' };
const iso = (d) => new Date(d).toISOString();
const stampOut = (v) => { const s = v ? dates.stamp(v) : null; return s ? { date: s.date, time: { en: s.time_en, ar: s.time_ar }, iso: s.iso } : null; };
const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || '';

const shape = S.obj({
  name: S.str({ min: 2, max: 100 }),
  segment: S.str({ min: 1, max: 20, pattern: new RegExp(`^(${SEGMENT_KEYS.join('|')})$`) }),
  body: S.str({ min: 2, max: 1000 }),
});

// ---- the sending window (Admin can change or switch it off); times are Asia/Beirut and a window may cross midnight
const minutes = (hhmm) => { const [h, mi] = hhmm.split(':').map(Number); return h * 60 + mi; };
function inWindow(m, at) {
  if (!m.send_window_enabled) return true;
  const t = minutes(dates.stamp(at).time24); const s = minutes(m.send_window_start); const e = minutes(m.send_window_end);
  if (s === e) return true;
  return s < e ? t >= s && t < e : t >= s || t < e;
}

const renderBody = (body, c) => String(body).replace(/\{name\}/g, firstName(c.name) || 'زبوننا الكريم').replace(/\{points\}/g, String(c.points_balance || 0));

function out(c, counts = null) {
  return {
    id: c.id, name: c.name, segment: c.segment, body: c.body, simulated: true, status: c.status,
    scheduled_at: stampOut(c.scheduled_at), created_at: stampOut(c.created_at), confirmed_at: stampOut(c.confirmed_at), confirmed_recipients: c.confirmed_recipients,
    started_at: stampOut(c.started_at), finished_at: stampOut(c.finished_at), cancelled_at: stampOut(c.cancelled_at), counts,
  };
}
async function countsFor(db, id) {
  const rows = (await db.query('SELECT status, count(*) AS n FROM marketing_messages WHERE campaign_id = $1 GROUP BY status', [id])).rows;
  const c = { queued: 0, simulated_sent: 0, simulated_failed: 0, skipped: 0 };
  for (const r of rows) c[r.status] = Number(r.n);
  return { ...c, total: c.queued + c.simulated_sent + c.simulated_failed + c.skipped };
}

async function createCampaign(db, raw, actor, now) {
  const input = S.parse(shape, raw);
  return db.withTransaction(async (client) => {
    const r = await client.query('INSERT INTO marketing_campaigns (name, segment, body, created_by, created_at) VALUES ($1,$2,$3,$4,$5) RETURNING id', [input.name, input.segment, input.body, actor.id, iso(now)]);
    await logAudit(client, actor, 'campaign_created', r.rows[0].id, `${input.segment}: ${input.name}`.slice(0, 200));
    return r.rows[0].id;
  });
}
async function loadCampaign(db, id) {
  const c = (await db.query('SELECT * FROM marketing_campaigns WHERE id = $1', [id])).rows[0];
  if (!c) throw httpError(404, 'not_found');
  return c;
}
async function updateCampaign(db, id, raw, actor) {
  const input = S.parse(shape, raw);
  return db.withTransaction(async (client) => {
    const r = await client.query("UPDATE marketing_campaigns SET name = $1, segment = $2, body = $3 WHERE id = $4 AND status = 'draft' RETURNING id", [input.name, input.segment, input.body, id]);
    if (!r.rows[0]) { await loadCampaign(client, id); throw httpError(409, 'not_a_draft'); }
    await logAudit(client, actor, 'campaign_edited', id, input.name.slice(0, 200));
  });
}
async function listCampaigns(db) {
  const rows = (await db.query('SELECT * FROM marketing_campaigns ORDER BY id DESC LIMIT 100')).rows;
  const res = [];
  for (const c of rows) res.push(out(c, await countsFor(db, c.id)));
  return res;
}

// what the customers WOULD receive (3 real examples with masked numbers) and the audience numbers, for any draft body/segment
async function preview(db, raw, m, now) {
  const input = S.parse(shape, raw);
  const samples = (await sampleRecipients(db, input.segment, m, now, 3)).map((r) => ({ to: maskPhone(r.phone), text: renderBody(input.body, r) }));
  return {
    simulated: true, length: input.body.length, generic: renderBody(input.body, { name: '', points: 0 }), samples,
    audience: await countSegment(db, input.segment, m, now), window: { enabled: m.send_window_enabled, start: m.send_window_start, end: m.send_window_end, open_now: inWindow(m, now) },
  };
}

// Super Admin confirms: the audience is counted AGAIN and must equal what the admin saw, otherwise nothing is scheduled.
async function confirmCampaign(db, id, raw, actor, m, now) {
  const input = S.parse(S.obj({ expected_recipients: S.int({ min: 0 }), scheduled_at: S.str({ max: 40, def: '' }) }), raw);
  const c = await loadCampaign(db, id);
  if (c.status !== 'draft') throw httpError(409, 'not_a_draft');
  const counts = await countSegment(db, c.segment, m, now);
  if (counts.eligible_now !== input.expected_recipients) throw httpError(409, 'audience_changed', { eligible_now: counts.eligible_now });
  if (counts.eligible_now === 0) throw httpError(400, 'no_recipients');
  let at = now;
  if (input.scheduled_at) {
    at = new Date(input.scheduled_at);
    if (Number.isNaN(at.getTime())) throw httpError(400, 'validation', { errors: { scheduled_at: 'invalid_date' } });
    if (at.getTime() < now.getTime() - 60000) throw httpError(400, 'validation', { errors: { scheduled_at: 'in_the_past' } });
  }
  return db.withTransaction(async (client) => {
    const r = await client.query("UPDATE marketing_campaigns SET status = 'scheduled', scheduled_at = $1, confirmed_by = $2, confirmed_at = $3, confirmed_recipients = $4 WHERE id = $5 AND status = 'draft' RETURNING id",
      [iso(at), actor.id, iso(now), counts.eligible_now, id]);
    if (!r.rows[0]) throw httpError(409, 'not_a_draft');
    await logAudit(client, actor, 'campaign_confirmed', id, `${counts.eligible_now} recipients, at ${iso(at)}`);
    return { scheduled_at: stampOut(at), confirmed_recipients: counts.eligible_now };
  });
}

async function cancelCampaign(db, id, actor, now) {
  await loadCampaign(db, id);
  return db.withTransaction(async (client) => {
    const r = await client.query("UPDATE marketing_campaigns SET status = 'cancelled', cancelled_by = $1, cancelled_at = $2 WHERE id = $3 AND status IN ('draft', 'scheduled', 'sending') RETURNING id", [actor.id, iso(now), id]);
    if (!r.rows[0]) throw httpError(409, 'cannot_cancel');
    await client.query("UPDATE marketing_messages SET status = 'skipped', skip_reason = 'campaign_cancelled', processed_at = $1 WHERE campaign_id = $2 AND status = 'queued'", [iso(now), id]);
    await logAudit(client, actor, 'campaign_cancelled', id, '');
  });
}

async function report(db, id, { page = 1 } = {}) {
  const c = await loadCampaign(db, id);
  const size = 50; const off = (Math.max(Number(page) || 1, 1) - 1) * size;
  const rows = (await db.query(`SELECT phone, status, skip_reason, processed_at FROM marketing_messages WHERE campaign_id = $1 ORDER BY id LIMIT ${size} OFFSET ${off}`, [id])).rows;
  return {
    ...out(c, await countsFor(db, id)),
    messages: rows.map((r) => ({ to: maskPhone(r.phone), status: r.status, reason: r.skip_reason, processed_at: stampOut(r.processed_at) })),         // masked: never the full number
  };
}

const failureFraction = (campaignId, phone) => parseInt(crypto.createHash('sha256').update(`${campaignId}:${phone}`).digest('hex').slice(0, 8), 16) / 0xffffffff;

// One worker step. Safe to run twice at the same time: every state change is a conditional UPDATE, and (campaign, phone) is unique.
async function runDue(db, m, clock = () => new Date()) {
  const result = { started: 0, simulated_sent: 0, simulated_failed: 0, skipped: 0, completed: 0, held: false };
  if (!inWindow(m, clock())) { result.held = true; return result; }
  const due = (await db.query("SELECT id, segment FROM marketing_campaigns WHERE status = 'scheduled' AND scheduled_at <= $1 ORDER BY scheduled_at, id", [iso(clock())])).rows;
  for (const c of due) {
    const claimed = (await db.query("UPDATE marketing_campaigns SET status = 'sending', started_at = $1 WHERE id = $2 AND status = 'scheduled' RETURNING id", [iso(clock()), c.id])).rows[0];
    if (!claimed) continue;                                                                          // another worker took it
    const params = [c.id]; const clause = segmentClause(c.segment, m, clock(), params);
    await db.query(`INSERT INTO marketing_messages (campaign_id, phone, status, queued_at) SELECT $1, d.phone, 'queued', '${iso(clock())}' FROM customer_directory d WHERE ${clause} AND d.consent_state = 'opt_in' ON CONFLICT DO NOTHING`, params);
    await logAudit(db, SYSTEM, 'campaign_started', c.id, 'simulated');
    result.started += 1;
  }
  const queued = (await db.query("SELECT mm.id, mm.phone, mm.campaign_id FROM marketing_messages mm JOIN marketing_campaigns c ON c.id = mm.campaign_id WHERE mm.status = 'queued' AND c.status = 'sending' ORDER BY mm.id LIMIT 500")).rows;
  for (const q of queued) {
    if (!inWindow(m, clock())) { result.held = true; break; }
    let status = 'simulated_sent'; let reason = '';
    const state = await consentState(db, q.phone);                                                     // the latest word of the customer wins, checked for EVERY message
    if (state !== 'opt_in') { status = 'skipped'; reason = state === 'opt_out' ? 'opted_out' : 'no_consent'; }
    else if (m.min_hours_between) {
      const recent = (await db.query("SELECT 1 FROM marketing_messages mm WHERE mm.phone = $1 AND mm.status = 'simulated_sent' AND mm.processed_at >= $2 AND mm.campaign_id <> $3 LIMIT 1", [q.phone, iso(new Date(clock().getTime() - m.min_hours_between * 3600000)), q.campaign_id])).rows[0];
      if (recent) { status = 'skipped'; reason = 'too_soon'; }
    }
    if (status === 'simulated_sent' && m.simulated_failure_percent > 0 && failureFraction(q.campaign_id, q.phone) * 100 < m.simulated_failure_percent) { status = 'simulated_failed'; reason = 'simulated test failure'; }
    const won = (await db.query("UPDATE marketing_messages SET status = $1, skip_reason = $2, processed_at = $3 WHERE id = $4 AND status = 'queued' RETURNING id", [status, reason, iso(clock()), q.id])).rows[0];
    if (won) result[status] += 1;
  }
  const done = (await db.query("UPDATE marketing_campaigns SET status = 'completed', finished_at = $1 WHERE status = 'sending' AND NOT EXISTS (SELECT 1 FROM marketing_messages mm WHERE mm.campaign_id = marketing_campaigns.id AND mm.status = 'queued') RETURNING id", [iso(clock())])).rows;
  for (const d of done) { await logAudit(db, SYSTEM, 'campaign_completed', d.id, 'simulated'); result.completed += 1; }
  return result;
}

module.exports = { createCampaign, updateCampaign, listCampaigns, loadCampaign, preview, confirmCampaign, cancelCampaign, report, runDue, inWindow, renderBody, SEGMENT_KEYS };
