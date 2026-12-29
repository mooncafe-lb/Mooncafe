'use strict';
// Phase 1: the customer directory (a read-only VIEW), the consent ledger, and the segments.
const test = require('node:test');
const assert = require('node:assert/strict');
const { world, DAY, NOW, OWNER } = require('./helpers/marketing-world');
const { hashRow } = require('../server/lib/marketing/consent');

const rowsByPhone = async (w) => Object.fromEntries((await w.db.query('SELECT * FROM customer_directory')).rows.map((r) => [r.phone, r]));

test('every customer who orders (even once, even if the order is not finished) appears in the directory automatically', async () => {
  const w = await world();
  assert.equal((await w.db.query('SELECT count(*) AS n FROM customer_directory')).rows[0].n, 0);
  await w.order({ phone: '71123456', name: 'Sara Haddad', status: 'pending' });
  const d = await rowsByPhone(w); assert.deepEqual(Object.keys(d), ['+96171123456']);
  assert.deepEqual([d['+96171123456'].name, Number(d['+96171123456'].orders_placed), Number(d['+96171123456'].orders_completed), Number(d['+96171123456'].spend_lbp)], ['Sara Haddad', 1, 0, 0]);
  assert.equal(d['+96171123456'].consent_state, 'none');                                                   // an order is NOT consent
});

test('one profile per phone number, whatever the typed format; completed orders only; delivery fees count in the spending', async () => {
  const w = await world();
  await w.order({ phone: '71123456', name: 'Sara', daysAgo: 30, status: 'completed' });                 // 300,000
  await w.order({ phone: '+96171123456', name: 'Sara H.', daysAgo: 20, status: 'completed', fulfillment: 'delivery' });   // 300,000 + 50,000 fee
  await w.order({ phone: '71 123 456', name: 'Sara Haddad', daysAgo: 10, status: 'cancelled' });
  await w.order({ phone: '0096171123456', name: 'Sara Haddad', daysAgo: 1, status: 'pending' });
  const d = await rowsByPhone(w); assert.deepEqual(Object.keys(d), ['+96171123456']);                       // ONE profile
  const r = d['+96171123456'];
  assert.deepEqual([Number(r.orders_placed), Number(r.orders_completed), Number(r.spend_lbp)], [4, 2, 650000]);
  assert.equal(r.name, 'Sara Haddad');                                                                      // the name on the latest order
  assert.equal(new Date(r.first_order_at).toISOString(), new Date(NOW.getTime() - 30 * DAY).toISOString());   // first / last COMPLETED order
  assert.equal(new Date(r.last_order_at).toISOString(), new Date(NOW.getTime() - 20 * DAY).toISOString());
  for (const p of Object.keys(await rowsByPhone(w))) assert.match(p, /^\+\d{9,15}$/);                      // E.164 only
  const ref = (await w.db.query("SELECT count(*) AS n, COALESCE(SUM(total_lbp),0) AS s FROM orders WHERE phone = '+96171123456' AND status = 'completed'")).rows[0];
  assert.deepEqual([Number(ref.n), Number(ref.s)], [2, 650000]);                                            // the view agrees with an independent calculation
});

test('loyalty accounts with no order are in the directory too, and a phone with both appears once', async () => {
  const w = await world();
  await w.loyaltyAccount('+96170555111', 25, 'Walk-in Karim');
  await w.order({ phone: '03987654', name: 'Layla', status: 'completed' }); await w.loyaltyAccount('+9613987654', 6, 'Layla');
  const d = await rowsByPhone(w); assert.deepEqual(Object.keys(d).sort(), ['+9613987654', '+96170555111']);                  // (sorted as text)
  assert.deepEqual([d['+96170555111'].name, Number(d['+96170555111'].orders_placed), Number(d['+96170555111'].points_balance), d['+96170555111'].last_order_id], ['Walk-in Karim', 0, 25, null]);
  assert.deepEqual([Number(d['+9613987654'].orders_completed), Number(d['+9613987654'].points_balance)], [1, 6]);
  const list = await w.svc.listCustomers({}); const refs = list.customers.map((c) => c.ref).sort();
  assert.ok(refs.some((r) => r.startsWith('a')) && refs.some((r) => r.startsWith('o')));                    // opaque references, never a phone number
});

test('the directory is a read-only VIEW over the existing records: no customers table exists', async () => {
  const w = await world();
  const objects = (await w.db.query("SELECT name, type FROM sqlite_master WHERE name LIKE '%customer%'")).rows;
  assert.deepEqual(objects.map((o) => [o.name, o.type]), [['customer_directory', 'view']]);
  await assert.rejects(w.db.query("INSERT INTO customer_directory (phone) VALUES ('+96171000000')"));      // a view cannot be written to
});

test('placing orders never creates a marketing consent', async () => {
  const w = await world();
  for (let i = 0; i < 4; i++) await w.order({ phone: '71123456', daysAgo: i });
  assert.equal((await w.db.query('SELECT count(*) AS n FROM marketing_consents')).rows[0].n, 0);
  assert.equal((await w.svc.segmentCounts()).find((s) => s.segment === 'all').consented, 0);
});

test('opt-in: Super Admin only, WhatsApp-message source only, with real evidence; opt-out: Super Admin and Manager, effective at once', async () => {
  const w = await world(); await w.order({ phone: '71123456' });
  const post = (who, body) => who('POST', '/marketing/consents', body);
  const good = { phone: '71123456', action: 'opt_in', source: 'whatsapp_message', evidence: 'Customer wrote "اشتراك" on 2026-12-01 at 18:20' };
  assert.equal((await post(w.mona, good)).statusCode, 403); assert.equal((await post(w.ahmad, good)).statusCode, 403);       // a Manager cannot record an opt-in
  assert.equal((await post(w.owner, { ...good, source: 'in_person' })).statusCode, 400);                                  // other sources are not accepted in Phase 1
  assert.equal((await post(w.owner, { ...good, evidence: 'ok' })).statusCode, 400);                                       // evidence is mandatory
  assert.equal((await post(w.owner, { ...good, phone: '123' })).statusCode, 400);
  const ok = await post(w.owner, good); assert.equal(ok.statusCode, 201); assert.equal(ok.body.phone_masked, '+961 71 ••• 456');
  assert.equal((await post(w.owner, good)).statusCode, 409);                                                                 // already opted in
  assert.equal((await w.svc.segmentCounts()).find((s) => s.segment === 'opted_in').in_segment, 1);
  const out = await post(w.mona, { phone: '+96171123456', action: 'opt_out' });                                              // a Manager can stop messages, and it counts immediately
  assert.equal(out.statusCode, 201);
  assert.equal((await w.svc.segmentCounts()).find((s) => s.segment === 'opted_in').in_segment, 0);
  assert.equal((await post(w.mona, { phone: '71123456', action: 'opt_out' })).statusCode, 409);
  assert.equal((await post(w.ahmad, { phone: '71123456', action: 'opt_out' })).statusCode, 403);
  assert.equal((await post(w.owner, good)).statusCode, 201);                                                                 // the customer asks again later: allowed
  const card = (await w.owner('GET', `/marketing/customers/o${(await w.db.query('SELECT id FROM orders LIMIT 1')).rows[0].id}`)).body;
  assert.deepEqual(card.consent_history.map((h) => [h.action, h.source]), [['opt_in', 'whatsapp_message'], ['opt_out', 'whatsapp_message'], ['opt_in', 'whatsapp_message']]);
  assert.match(card.consent_history[1].evidence, /Opt-out recorded from the dashboard by Mona Manager/); assert.equal(card.consent_history[1].recorded_by, 'Mona Manager');
  const audit = (await w.owner('GET', '/marketing/audit')).body.audit.map((a) => [a.action, a.admin_name]);
  assert.deepEqual(audit.slice(0, 3), [['consent_opt_in', 'Rita Owner'], ['consent_opt_out', 'Mona Manager'], ['consent_opt_in', 'Rita Owner']]);
  assert.ok(!JSON.stringify(await w.svc.audit(50)).includes('71123456'));                                                    // the audit never holds a full number
});

test('the consent ledger and the audit trail refuse UPDATE and DELETE, and a hidden change is detected by the hash chain', async () => {
  const w = await world();
  for (const p of ['71000001', '71000002', '71000003']) await w.optIn(p);
  for (const table of ['marketing_consents', 'marketing_audit']) {
    await assert.rejects(w.db.query(`UPDATE ${table} SET id = id`), /append-only: UPDATE/);
    await assert.rejects(w.db.query(`DELETE FROM ${table}`), /append-only: DELETE/);
  }
  assert.deepEqual(await w.svc.verifyConsentChain(OWNER), { ok: true, count: 3 });
  await w.db.query('DROP TRIGGER marketing_consents_no_update');                                                             // someone with database access disables the protection and edits a row
  await w.db.query("UPDATE marketing_consents SET action = 'opt_in', evidence = 'edited afterwards, silently' WHERE id = 2");
  assert.deepEqual(await w.svc.verifyConsentChain(OWNER), { ok: false, count: 3, broken_at: 2, reason: 'row_changed' });
  await w.db.query('DROP TRIGGER marketing_consents_no_delete'); await w.db.query('DELETE FROM marketing_consents WHERE id = 1');
  assert.equal((await w.svc.verifyConsentChain(OWNER)).ok, false);
  assert.equal((await w.owner('GET', '/marketing/consents/verify')).statusCode, 200);
  assert.equal((await w.mona('GET', '/marketing/consents/verify')).statusCode, 403);                                        // the check is a Super Admin action
});

test('simultaneous consent records never fork the chain', async () => {
  const w = await world();
  await Promise.all(['71000001', '71000002', '71000003', '71000004', '71000005', '71000006'].map((p) => w.optIn(p)));
  assert.deepEqual(await w.svc.verifyConsentChain(OWNER), { ok: true, count: 6 });
  assert.equal((await w.db.query('SELECT count(DISTINCT prev_hash) AS n FROM marketing_consents')).rows[0].n, 6);
  assert.equal(hashRow({ prev_hash: 'x', phone: '+9617', action: 'opt_in', source: 's', wording_version: '', evidence: 'e', recorded_by: 1, recorded_by_name: 'n', created_at: '2026-01-01T00:00:00.000Z' }).length, 64);
});

test('segments and the three audience numbers match an independent calculation, and follow the thresholds set in Admin', async () => {
  const w = await world();
  await w.order({ phone: '71000001', daysAgo: 5 });                                                             // A: new
  for (const a of [100, 60, 10]) await w.order({ phone: '71000002', daysAgo: a });                              // B: returning
  for (const a of [40, 30, 20, 10, 2]) await w.order({ phone: '71000003', daysAgo: a });                        // C: frequent
  for (const a of [120, 100]) await w.order({ phone: '71000004', daysAgo: a });                                 // D: inactive
  await w.order({ phone: '71000005', daysAgo: 50 });                                                            // E: inactive
  await w.order({ phone: '71000006', daysAgo: 3, status: 'cancelled' });                                        // F: never completed
  await w.loyaltyAccount('+96171000007', 25);                                                                   // G: loyalty only
  await w.order({ phone: '71000008', daysAgo: 3 }); await w.loyaltyAccount('+96171000008', 12);                // H: new + loyalty
  for (const p of ['71000001', '71000002', '71000003', '71000007']) await w.optIn(p);
  await w.optIn('71000004'); await w.optOut('71000004');                                                        // D opted in then out
  const counts = Object.fromEntries((await w.svc.segmentCounts()).map((s) => [s.segment, s]));
  const phones = (n) => n.map((x) => `+9617100000${x}`);
  const expect = { all: phones([1, 2, 3, 4, 5, 6, 7, 8]), new: phones([1, 8]), returning: phones([2, 3, 4]), frequent: phones([3]), inactive: phones([4, 5]), loyalty: phones([7, 8]), opted_in: phones([1, 2, 3, 7]) };
  const consented = new Set(phones([1, 2, 3, 7]));
  for (const [seg, list] of Object.entries(expect)) {
    assert.equal(counts[seg].in_segment, list.length, `${seg} in segment`);
    assert.equal(counts[seg].consented, list.filter((p) => consented.has(p)).length, `${seg} consented`);
    assert.equal(counts[seg].eligible_now, counts[seg].consented, `${seg} eligible now`);
    assert.equal(counts[seg].no_consent, counts[seg].in_segment - counts[seg].consented);
  }
  for (const seg of ['new', 'returning', 'frequent', 'inactive', 'loyalty']) assert.equal((await w.svc.listCustomers({ segment: seg })).total, expect[seg].length, seg);   // listing = counting
  await w.owner('PUT', '/marketing/settings', { ...(await w.svc.settings()), frequent_orders: 3, loyalty_min_points: 20, new_days: 60, inactive_days: 200 });   // Admin changes the thresholds
  const again = Object.fromEntries((await w.svc.segmentCounts()).map((s) => [s.segment, s.in_segment]));
  // frequent (>= 3 completed orders in 90 days): only C. loyalty (>= 20 points): only G. new (first order within 60 days): A, C, E, H. inactive (last order > 200 days ago): nobody.
  assert.deepEqual([again.frequent, again.loyalty, again.new, again.inactive], [1, 1, 4, 0]);
});
