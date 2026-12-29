'use strict';
// Customer segments, computed on the read-only view customer_directory. Thresholds come from the marketing settings (Admin can change them).
// "Consent" is NOT a segment filter that can be skipped: every audience count and every recipient list requires a valid, latest opt-in.
const { httpError } = require('../util');

const SEGMENT_KEYS = ['all', 'new', 'returning', 'frequent', 'inactive', 'loyalty', 'opted_in'];
const daysAgo = (now, n) => new Date(now.getTime() - n * 86400000).toISOString();

function segmentClause(key, m, now, params) {
  const p = (v) => { params.push(v); return `$${params.length}`; };
  switch (key) {
    case 'all': return '1 = 1';
    case 'new': return `(d.orders_completed >= 1 AND d.first_order_at >= ${p(daysAgo(now, m.new_days))})`;
    case 'returning': return `d.orders_completed >= ${p(m.returning_orders)}`;
    case 'frequent': return `(SELECT count(*) FROM orders x WHERE x.phone = d.phone AND x.status = 'completed' AND x.created_at >= ${p(daysAgo(now, m.frequent_days))}) >= ${p(m.frequent_orders)}`;
    case 'inactive': return `(d.orders_completed >= 1 AND d.last_order_at < ${p(daysAgo(now, m.inactive_days))})`;
    case 'loyalty': return `d.points_balance >= ${p(m.loyalty_min_points)}`;
    case 'opted_in': return "d.consent_state = 'opt_in'";
    default: throw httpError(400, 'validation', { errors: { segment: 'unknown_segment' } });
  }
}
// customers who already got a (simulated) message too recently, when the optional minimum gap is switched on
function tooSoonClause(m, now, params) {
  if (!m.min_hours_between) return '';
  params.push(new Date(now.getTime() - m.min_hours_between * 3600000).toISOString());
  return `AND NOT EXISTS (SELECT 1 FROM marketing_messages mm WHERE mm.phone = d.phone AND mm.status = 'simulated_sent' AND mm.processed_at >= $${params.length})`;
}

async function count(db, sql, params) { return Number((await db.query(sql, params)).rows[0].n); }

// The three numbers shown before any sending: in the segment / with valid consent / eligible right now.
async function countSegment(db, key, m, now) {
  let params = []; const clause = segmentClause(key, m, now, params);
  const inSegment = await count(db, `SELECT count(*) AS n FROM customer_directory d WHERE ${clause}`, params);
  params = []; const c2 = segmentClause(key, m, now, params);
  const consented = await count(db, `SELECT count(*) AS n FROM customer_directory d WHERE ${c2} AND d.consent_state = 'opt_in'`, params);
  params = []; const c3 = segmentClause(key, m, now, params); const soon = tooSoonClause(m, now, params);
  const eligible = await count(db, `SELECT count(*) AS n FROM customer_directory d WHERE ${c3} AND d.consent_state = 'opt_in' ${soon}`, params);
  return { segment: key, in_segment: inSegment, consented, no_consent: inSegment - consented, blocked_too_soon: consented - eligible, eligible_now: eligible };
}

async function allCounts(db, m, now) { const out = []; for (const k of SEGMENT_KEYS) out.push(await countSegment(db, k, m, now)); return out; }

// the rows to show in a preview (never more than `limit`)
async function sampleRecipients(db, key, m, now, limit = 3) {
  const params = []; const clause = segmentClause(key, m, now, params); const soon = tooSoonClause(m, now, params);
  return (await db.query(`SELECT d.phone, d.name, d.points_balance FROM customer_directory d WHERE ${clause} AND d.consent_state = 'opt_in' ${soon} ORDER BY d.phone LIMIT ${Number(limit) | 0}`, params)).rows;
}

module.exports = { SEGMENT_KEYS, segmentClause, tooSoonClause, countSegment, allCounts, sampleRecipients };
