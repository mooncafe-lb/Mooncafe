'use strict';
// The customer directory (read-only view). Lists show MASKED numbers; the full number appears only inside a customer's card.
const { httpError } = require('../util');
const { normalizePhone } = require('../whatsapp');
const dates = require('../dates');
const { maskPhone } = require('./mask');
const { segmentClause } = require('./segments');
const consent = require('./consent');

const likeTerm = (q) => `%${String(q).toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;
const stampOut = (v) => { const s = v ? dates.stamp(v) : null; return s ? { date: s.date, time: { en: s.time_en, ar: s.time_ar }, iso: s.iso } : null; };
// an opaque reference (no phone number in any URL): o<order id> or a<loyalty account id>
const refFor = (r) => (r.last_order_id ? `o${r.last_order_id}` : `a${r.loyalty_account_id}`);

function summary(r) {
  return {
    ref: refFor(r), name: r.name, phone_masked: maskPhone(r.phone),
    orders_placed: Number(r.orders_placed), orders_completed: Number(r.orders_completed), spend_lbp: Number(r.spend_lbp),
    first_order_at: stampOut(r.first_order_at), last_order_at: stampOut(r.last_order_at),
    points_balance: Number(r.points_balance), has_loyalty_account: !!r.loyalty_account_id,
    consent_state: r.consent_state, marketing_eligible: r.consent_state === 'opt_in',
  };
}

async function listCustomers(db, { q = '', segment = 'all', page = 1, page_size = 25 } = {}, m, now) {
  const params = []; const where = [segmentClause(segment, m, now, params)];
  const term = String(q || '').trim();
  if (term) {
    const phone = normalizePhone(term);
    if (phone) { params.push(phone.e164); where.push(`d.phone = $${params.length}`); }
    else {
      const digits = term.replace(/\D/g, '');
      params.push(likeTerm(term)); const n = params.length;
      let clause = `lower(d.name) LIKE $${n} ESCAPE '\\'`;
      if (digits.length >= 4 && /^[\d\s+()-]+$/.test(term)) { params.push(`%${digits.replace(/^0+/, '')}%`); clause += ` OR d.phone LIKE $${params.length}`; }
      where.push(`(${clause})`);
    }
  }
  const size = Math.min(Math.max(Number(page_size) || 25, 1), 100); const off = (Math.max(Number(page) || 1, 1) - 1) * size;
  const total = Number((await db.query(`SELECT count(*) AS n FROM customer_directory d WHERE ${where.join(' AND ')}`, params)).rows[0].n);
  const rows = (await db.query(`SELECT d.* FROM customer_directory d WHERE ${where.join(' AND ')} ORDER BY d.last_order_at DESC NULLS LAST, d.phone LIMIT ${size} OFFSET ${off}`, params)).rows;
  return { total, page: Math.max(Number(page) || 1, 1), page_size: size, customers: rows.map(summary) };
}

async function phoneForRef(db, ref) {
  const m = /^([oa])(\d{1,12})$/.exec(String(ref || ''));
  if (!m) throw httpError(404, 'not_found');
  const row = (await db.query(m[1] === 'o' ? 'SELECT phone FROM orders WHERE id = $1' : 'SELECT phone FROM loyalty_accounts WHERE id = $1', [Number(m[2])])).rows[0];
  if (!row) throw httpError(404, 'not_found');
  return row.phone;
}

// the customer's card: the only place a full phone number is shown
async function getCard(db, ref) {
  const phone = await phoneForRef(db, ref);
  const d = (await db.query('SELECT * FROM customer_directory WHERE phone = $1', [phone])).rows[0];
  if (!d) throw httpError(404, 'not_found');
  const orders = (await db.query('SELECT id, daily_number, order_date, public_code, status, fulfillment, total_lbp, created_at FROM orders WHERE phone = $1 ORDER BY created_at DESC, id DESC LIMIT 100', [phone])).rows;
  const account = d.loyalty_account_id ? (await db.query('SELECT points_balance, lifetime_points, phone_verified_at FROM loyalty_accounts WHERE id = $1', [d.loyalty_account_id])).rows[0] : null;
  return {
    ...summary(d), phone,
    loyalty: account ? { balance: Number(account.points_balance), lifetime: Number(account.lifetime_points), phone_verified: !!account.phone_verified_at } : null,
    orders: orders.map((o) => ({ number: o.daily_number || null, code: o.public_code, status: o.status, fulfillment: o.fulfillment, total_lbp: Number(o.total_lbp), at: stampOut(o.created_at) })),
    consent_history: await consent.history(db, phone),
  };
}

module.exports = { listCustomers, getCard, summary };
