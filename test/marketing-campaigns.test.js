'use strict';
// Phase 1: SIMULATED campaigns - lifecycle, window, consent re-check, duplicates, cancel, permissions, privacy, settings, before migration 010.
const test = require('node:test');
const assert = require('node:assert/strict');
const { world, dispatch, H } = require('./helpers/marketing-world');
const { startMarketingWorker } = require('../server/lib/marketing/worker');

const PHONES = ['71000001', '71000002', '71000003'];
async function audience(w) {
  for (const [i, p] of PHONES.entries()) { await w.order({ phone: p, name: `Customer Number${i + 1}`, daysAgo: 5 + i }); await w.optIn(p); }
  await w.order({ phone: '71000004', name: 'No Consent', daysAgo: 4 });                                  // never opted in
  await w.order({ phone: '71000005', name: 'Opted Out', daysAgo: 4 }); await w.optIn('71000005'); await w.optOut('71000005');
}
const BODY = 'مرحباً {name}! عندك {points} نقطة وخصم خاص اليوم';
async function confirmed(w, { segment = 'all', at } = {}) {
  const id = (await w.owner('POST', '/marketing/campaigns', { name: 'Winter offer', segment, body: BODY })).body.id;
  const pre = (await w.owner('POST', '/marketing/preview', { name: 'Winter offer', segment, body: BODY })).body;
  const res = await w.owner('POST', `/marketing/campaigns/${id}/confirm`, { expected_recipients: pre.audience.eligible_now, scheduled_at: at || '' });
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  return id;
}
const setMarketing = async (w, patch) => assert.equal((await w.owner('PUT', '/marketing/settings', { ...(await w.svc.settings()), ...patch })).statusCode, 200);
const report = async (w, id) => (await w.owner('GET', `/marketing/campaigns/${id}`)).body;
const fullPhones = /\+961\d{8}|\b7100000\d\b|\b03?\d{7}\b/;

test('lifecycle: draft, preview with the real audience, confirm (audience re-counted), run, report - all marked simulated', async () => {
  const w = await world(); await audience(w);
  const make = { name: 'Winter offer', segment: 'all', body: BODY };
  assert.equal((await w.mona('POST', '/marketing/campaigns', make)).statusCode, 403);                          // a Manager cannot create
  const id = (await w.owner('POST', '/marketing/campaigns', make)).body.id;
  assert.equal((await w.mona('POST', '/marketing/preview', make)).statusCode, 403);
  const pre = (await w.owner('POST', '/marketing/preview', make)).body;
  assert.equal(pre.simulated, true);
  assert.deepEqual([pre.audience.in_segment, pre.audience.consented, pre.audience.no_consent, pre.audience.eligible_now], [5, 3, 2, 3]);
  assert.equal(pre.samples.length, 3); for (const s of pre.samples) { assert.match(s.to, /^\+961 71 ••• \d{3}$/); assert.match(s.text, /^مرحباً Customer! عندك \d+ نقطة/); }
  assert.match(pre.generic, /^مرحباً زبوننا الكريم! عندك 0 نقطة/);
  const confirm = (who, body) => who('POST', `/marketing/campaigns/${id}/confirm`, body);
  assert.equal((await confirm(w.mona, { expected_recipients: 3 })).statusCode, 403);
  const stale = await confirm(w.owner, { expected_recipients: 5 });                                           // the admin saw another number: nothing is scheduled
  assert.equal(stale.statusCode, 409); assert.deepEqual([stale.body.error, stale.body.eligible_now], ['audience_changed', 3]);
  assert.equal((await confirm(w.owner, { expected_recipients: 3, scheduled_at: 'not a date' })).statusCode, 400);
  assert.equal((await confirm(w.owner, { expected_recipients: 3, scheduled_at: new Date(w.clock.t.getTime() - 3600000).toISOString() })).statusCode, 400);   // in the past
  assert.equal((await confirm(w.owner, { expected_recipients: 3 })).statusCode, 200);
  assert.equal((await confirm(w.owner, { expected_recipients: 3 })).statusCode, 409);                         // no second confirmation
  assert.equal((await w.owner('PUT', `/marketing/campaigns/${id}`, make)).statusCode, 409);                   // no edits once confirmed
  const run = await w.svc.campaigns.runDue();
  assert.deepEqual([run.started, run.simulated_sent, run.completed], [1, 3, 1]);
  const rep = await report(w, id);
  assert.deepEqual([rep.status, rep.simulated, rep.confirmed_recipients], ['completed', true, 3]);
  assert.deepEqual(rep.counts, { queued: 0, simulated_sent: 3, simulated_failed: 0, skipped: 0, total: 3 });
  assert.deepEqual(rep.messages.map((m) => m.status), ['simulated_sent', 'simulated_sent', 'simulated_sent']);
  assert.ok(rep.messages.every((m) => /^\+961 71 ••• \d{3}$/.test(m.to)));                                    // masked in reports
  assert.deepEqual((await w.owner('GET', '/marketing/audit')).body.audit.map((a) => a.action).filter((a) => a.startsWith('campaign')).reverse(), ['campaign_created', 'campaign_confirmed', 'campaign_started', 'campaign_completed']);
  assert.equal((await w.mona('GET', `/marketing/campaigns/${id}`)).statusCode, 200);                          // a Manager may read the report
});

test('a future date holds the campaign until its time', async () => {
  const w = await world(); await audience(w);
  const id = await confirmed(w, { at: new Date(w.clock.t.getTime() + 2 * 3600000).toISOString() });
  assert.deepEqual((await w.svc.campaigns.runDue()).started, 0); assert.equal((await report(w, id)).status, 'scheduled');
  w.clock.t = new Date(w.clock.t.getTime() + 2 * 3600000 + 1000);
  assert.equal((await w.svc.campaigns.runDue()).simulated_sent, 3); assert.equal((await report(w, id)).status, 'completed');
});

test('sending window (Asia/Beirut, editable): outside it nothing is processed; midnight-crossing windows and "off" work', async () => {
  const w = await world(); await audience(w);
  const id = await confirmed(w);
  w.clock.t = new Date('2026-12-10T21:30:00Z');                                                                // 23:30 in Beirut: outside 09:00-22:00
  assert.equal((await w.svc.campaigns.runDue()).held, true); assert.equal((await report(w, id)).status, 'scheduled');
  w.clock.t = new Date('2026-12-11T07:30:00Z');                                                                // 09:30 next morning
  assert.equal((await w.svc.campaigns.runDue()).simulated_sent, 3);
  const w2 = await world(); await audience(w2); await setMarketing(w2, { send_window_start: '22:00', send_window_end: '06:00' });      // a window that crosses midnight
  const id2 = await confirmed(w2);
  w2.clock.t = new Date('2026-12-10T10:00:00Z'); assert.equal((await w2.svc.campaigns.runDue()).held, true);       // 12:00 is outside
  w2.clock.t = new Date('2026-12-10T21:30:00Z'); assert.equal((await w2.svc.campaigns.runDue()).simulated_sent, 3);   // 23:30 is inside
  assert.equal((await report(w2, id2)).status, 'completed');
  const w3 = await world(); await audience(w3); await setMarketing(w3, { send_window_enabled: false }); await confirmed(w3);          // window switched off: any hour
  w3.clock.t = new Date('2026-12-10T23:00:00Z'); assert.equal((await w3.svc.campaigns.runDue()).simulated_sent, 3);                    // 01:00 in Beirut
  for (const bad of [{ send_window_start: '25:00' }, { send_window_end: '9am' }, { min_hours_between: 9999 }, { simulated_failure_percent: 101 }, { new_days: 0 }]) assert.equal((await w.owner('PUT', '/marketing/settings', { ...(await w.svc.settings()), ...bad })).statusCode, 400, JSON.stringify(bad));
  assert.equal((await w.owner('GET', '/marketing/audit')).body.audit.some((a) => a.action === 'settings_changed'), false);   // refused changes leave no trace
  await setMarketing(w, { new_days: 14 }); assert.ok((await w.owner('GET', '/marketing/audit')).body.audit.some((a) => a.action === 'settings_changed' && a.admin_name === 'Rita Owner'));
});

test('consent is checked again for EVERY message: someone who opts out before their turn is skipped, and non-consenting customers are never queued', async () => {
  const w = await world(); await audience(w);
  await confirmed(w);
  await w.optOut('71000002');                                                                                 // opts out after confirmation, before the run
  const run = await w.svc.campaigns.runDue();
  assert.deepEqual([run.simulated_sent, run.skipped], [2, 0]);                                                  // not even queued: enqueue only takes current opt-ins
  const w2 = await world(); await audience(w2);                                                                  // an opt-out that arrives AFTER the recipients were queued
  const id2 = (await w2.owner('POST', '/marketing/campaigns', { name: 'xx', segment: 'all', body: BODY })).body.id;
  await w2.db.query("UPDATE marketing_campaigns SET status = 'sending', started_at = $1 WHERE id = $2", [w2.clock.t.toISOString(), id2]);
  for (const p of PHONES) await w2.db.query('INSERT INTO marketing_messages (campaign_id, phone) VALUES ($1, $2)', [id2, `+961${p}`]);
  await w2.optOut('71000002');
  const run2 = await w2.svc.campaigns.runDue();
  assert.deepEqual([run2.simulated_sent, run2.skipped, run2.completed], [2, 1, 1]);
  const rep = await report(w2, id2); assert.deepEqual(rep.messages.map((m) => [m.status, m.reason]), [['simulated_sent', ''], ['skipped', 'opted_out'], ['simulated_sent', '']]);
  assert.equal((await w.db.query("SELECT count(*) AS n FROM marketing_messages WHERE phone IN ('+96171000004', '+96171000005')")).rows[0].n, 0);
});

test('optional minimum gap between two messages to the same customer (off by default)', async () => {
  const w = await world(); await audience(w);
  assert.equal((await w.svc.settings()).min_hours_between, 0);
  await confirmed(w); await w.svc.campaigns.runDue();
  const again = async () => (await w.owner('POST', '/marketing/preview', { name: 'again', segment: 'all', body: BODY })).body.audience;
  assert.equal((await again()).eligible_now, 3);                                                                // no cap: a second campaign right away is allowed
  await setMarketing(w, { min_hours_between: 24 });
  assert.deepEqual([(await again()).eligible_now, (await again()).blocked_too_soon], [0, 3]);
  const id = (await w.owner('POST', '/marketing/campaigns', { name: 'again', segment: 'all', body: BODY })).body.id;
  assert.equal((await w.owner('POST', `/marketing/campaigns/${id}/confirm`, { expected_recipients: 0 })).body.error, 'no_recipients');
  w.clock.t = new Date(w.clock.t.getTime() + 25 * 3600000); assert.equal((await again()).eligible_now, 3);
});

test('cancel: only the Super Admin; draft, scheduled and running campaigns; a finished one cannot be cancelled', async () => {
  const w = await world(); await audience(w);
  const a = await confirmed(w); const draft = (await w.owner('POST', '/marketing/campaigns', { name: 'dd', segment: 'all', body: BODY })).body.id;
  assert.equal((await w.mona('POST', `/marketing/campaigns/${a}/cancel`)).statusCode, 403);
  assert.equal((await w.owner('POST', `/marketing/campaigns/${a}/cancel`)).statusCode, 200);
  assert.equal((await w.owner('POST', `/marketing/campaigns/${draft}/cancel`)).statusCode, 200);
  assert.equal((await w.svc.campaigns.runDue()).started, 0); assert.equal((await report(w, a)).status, 'cancelled');
  const running = (await w.owner('POST', '/marketing/campaigns', { name: 'rr', segment: 'all', body: BODY })).body.id;           // one that is running: the remaining recipients are not sent
  await w.db.query("UPDATE marketing_campaigns SET status = 'sending' WHERE id = $1", [running]);
  for (const p of PHONES) await w.db.query('INSERT INTO marketing_messages (campaign_id, phone) VALUES ($1, $2)', [running, `+961${p}`]);
  assert.equal((await w.owner('POST', `/marketing/campaigns/${running}/cancel`)).statusCode, 200);
  assert.equal((await w.svc.campaigns.runDue()).simulated_sent, 0);
  assert.deepEqual((await report(w, running)).counts, { queued: 0, simulated_sent: 0, simulated_failed: 0, skipped: 3, total: 3 });
  const done = await confirmed(w); await w.svc.campaigns.runDue();
  assert.equal((await w.owner('POST', `/marketing/campaigns/${done}/cancel`)).statusCode, 409);
  assert.equal((await w.owner('GET', '/marketing/audit')).body.audit.filter((x) => x.action === 'campaign_cancelled').length, 3);
});

test('duplicate protection: simultaneous workers send each customer once; the database refuses a second row', async () => {
  const w = await world(); await audience(w);
  const id = await confirmed(w);
  const runs = await Promise.all([1, 2, 3, 4].map(() => w.svc.campaigns.runDue()));
  assert.equal(runs.reduce((n, r) => n + r.simulated_sent, 0), 3); assert.equal(runs.reduce((n, r) => n + r.started, 0), 1);
  assert.equal((await w.db.query('SELECT count(*) AS n FROM marketing_messages WHERE campaign_id = $1', [id])).rows[0].n, 3);
  await assert.rejects(w.db.query("INSERT INTO marketing_messages (campaign_id, phone) VALUES ($1, '+96171000001')", [id]), /UNIQUE/i);
  await assert.rejects(w.db.query("INSERT INTO marketing_messages (campaign_id, phone) VALUES ($1, '71000001')", [id]), /CHECK|constraint/i);   // phones must be E.164
  const second = await confirmed(w); assert.equal((await w.svc.campaigns.runDue()).simulated_sent, 3);         // a different campaign is a different send
  assert.notEqual(second, id);
});

test('simulation only: no "real" state can exist; test failures are deterministic and shown as simulated failures', async () => {
  const mk = async () => { const w = await world(); for (let i = 1; i <= 12; i++) { const p = `7100${String(i).padStart(4, '0')}`; await w.order({ phone: p }); await w.optIn(p); } return w; };
  const run = async (percent) => { const w = await mk(); await setMarketing(w, { simulated_failure_percent: percent }); const id = await confirmed(w); await w.svc.campaigns.runDue(); return { w, id, rep: await report(w, id) }; };
  const none = await run(0); assert.deepEqual([none.rep.counts.simulated_sent, none.rep.counts.simulated_failed], [12, 0]);
  const all = await run(100); assert.deepEqual([all.rep.counts.simulated_sent, all.rep.counts.simulated_failed], [0, 12]);
  const half1 = await run(50); const half2 = await run(50);
  assert.deepEqual(half1.rep.messages.map((m) => m.status), half2.rep.messages.map((m) => m.status));            // same data -> same outcome
  assert.ok(half1.rep.counts.simulated_failed > 0 && half1.rep.counts.simulated_sent > 0);
  assert.ok(half1.rep.messages.filter((m) => m.status === 'simulated_failed').every((m) => m.reason === 'simulated test failure'));
  const db = none.w.db;
  await assert.rejects(db.query("UPDATE marketing_messages SET status = 'sent' WHERE id = 1"), /CHECK|constraint/i);        // there is no "sent" or "delivered" state at all
  await assert.rejects(db.query("UPDATE marketing_messages SET status = 'delivered' WHERE id = 1"), /CHECK|constraint/i);
  await assert.rejects(db.query("UPDATE marketing_messages SET simulated = 0 WHERE id = 1"), /CHECK|constraint/i);
  await assert.rejects(db.query("UPDATE marketing_campaigns SET simulated = 0 WHERE id = 1"), /CHECK|constraint/i);
});

test('permissions: Super Admin everything; Manager sees the directory, segments and reports and can stop a customer; Staff and visitors nothing', async () => {
  const w = await world(); await audience(w); const id = await confirmed(w);
  const visitor = (method, url, body) => dispatch(w.adm, { method, url, body, headers: H });
  const ref = (await w.svc.listCustomers({})).customers[0].ref;
  const table = [
    ['GET', '/marketing/status', null, [200, 200, 403, 401]], ['GET', '/marketing/segments', null, [200, 200, 403, 401]], ['POST', '/marketing/customers/list', {}, [200, 200, 403, 401]],
    ['GET', `/marketing/customers/${ref}`, null, [200, 200, 403, 401]], ['GET', '/marketing/campaigns', null, [200, 200, 403, 401]], ['GET', `/marketing/campaigns/${id}`, null, [200, 200, 403, 401]], ['GET', '/marketing/settings', null, [200, 200, 403, 401]],
    ['GET', '/marketing/audit', null, [200, 403, 403, 401]], ['GET', '/marketing/consents/verify', null, [200, 403, 403, 401]], ['POST', '/marketing/preview', { name: 'ab', segment: 'all', body: 'hello' }, [200, 403, 403, 401]],
    ['POST', '/marketing/campaigns', { name: 'ab', segment: 'all', body: 'hello' }, [201, 403, 403, 401]], ['PUT', '/marketing/settings', null, [200, 403, 403, 401]],
    ['POST', `/marketing/campaigns/${id}/cancel`, null, [200, 403, 403, 401]],
  ];
  for (const [m, u, b, [sup, man, stf, vis]] of table) {
    const body = (m === 'PUT' && u === '/marketing/settings') ? await w.svc.settings() : b;
    assert.equal((await w.owner(m, u, body)).statusCode, sup, `owner ${m} ${u}`); assert.equal((await w.mona(m, u, body)).statusCode, man, `manager ${m} ${u}`);
    assert.equal((await w.ahmad(m, u, body)).statusCode, stf, `staff ${m} ${u}`); assert.equal((await visitor(m, u, body)).statusCode, vis, `visitor ${m} ${u}`);
  }
});

test('phone numbers are protected: masked in every list, report and audit; full only inside a customer card; never in URLs or logs', async () => {
  const w = await world(); await audience(w);
  const logs = []; const hooks = ['log', 'error', 'warn', 'info'].map((k) => { const o = console[k]; console[k] = (...a) => logs.push(a.join(' ')); return [k, o]; });
  let id; let pre; let listed; let card;
  try {
    id = await confirmed(w); await w.svc.campaigns.runDue();
    pre = (await w.owner('POST', '/marketing/preview', { name: 'ab', segment: 'all', body: BODY })).body;
    listed = (await w.owner('POST', '/marketing/customers/list', { q: '71000001' })).body;
    card = (await w.mona('GET', `/marketing/customers/${listed.customers[0].ref}`)).body;
  } finally { for (const [k, o] of hooks) console[k] = o; }
  const maskedOnly = { segments: (await w.owner('GET', '/marketing/segments')).body, campaigns: (await w.owner('GET', '/marketing/campaigns')).body, report: await report(w, id), audit: (await w.owner('GET', '/marketing/audit')).body, pre, status: (await w.owner('GET', '/marketing/status')).body, settings: (await w.owner('GET', '/marketing/settings')).body, listed };
  for (const [name, payload] of Object.entries(maskedOnly)) assert.ok(!fullPhones.test(JSON.stringify(payload)), `${name} shows a full phone number`);
  assert.equal(listed.customers[0].phone_masked, '+961 71 ••• 001'); assert.equal(card.phone, '+96171000001');                      // the card (Manager and Super Admin) shows the full number
  assert.equal((await w.owner('GET', `/marketing/customers/${listed.customers[0].ref}`)).body.phone, '+96171000001');
  assert.deepEqual(card.orders.map((o) => o.status), ['completed']); assert.equal(card.consent_state, 'opt_in');
  assert.ok(!/\d{7,}/.test(logs.join('\n')), 'a phone number was written to the logs');
  assert.deepEqual(w.adm.stack.map((l) => l.path).filter((p) => /phone/i.test(p)), []);                                           // no phone parameter in any route
  assert.equal((await w.owner('GET', '/marketing/customers/o999999')).statusCode, 404); assert.equal((await w.owner('GET', '/marketing/customers/71000001')).statusCode, 404);
  const store = JSON.stringify((await dispatch(w.pub, { method: 'GET', url: '/store' })).body); assert.ok(!/marketing|consent|campaign/i.test(store));   // nothing marketing-related is public
});

test('the customer list: search by name and by phone (any format), segment filter, paging', async () => {
  const w = await world(); await audience(w);
  assert.equal((await w.svc.listCustomers({})).total, 5);
  for (const q of ['71000002', '+96171000002', '71 000 002']) assert.deepEqual((await w.svc.listCustomers({ q })).customers.map((c) => c.name), ['Customer Number2'], q);
  assert.equal((await w.svc.listCustomers({ q: 'number' })).total, 3); assert.equal((await w.svc.listCustomers({ q: 'nobody' })).total, 0);
  assert.equal((await w.svc.listCustomers({ q: '100% real_name' })).total, 0);                                  // % and _ are plain characters
  assert.equal((await w.svc.listCustomers({ segment: 'opted_in' })).total, 3);
  const page = await w.svc.listCustomers({ page: 2, page_size: 2 }); assert.deepEqual([page.total, page.customers.length, page.page], [5, 2, 2]);
  assert.equal((await w.owner('POST', '/marketing/customers/list', { segment: 'nonsense' })).statusCode, 400);
});

test('settings: the marketing key is separate, audited, and changes nothing else; the generic settings route refuses it', async () => {
  const w = await world();
  const { loadAll } = require('../server/lib/settings');
  const before = await loadAll(w.db); const { marketing: _m, ...others } = before;
  assert.equal((await w.owner('PUT', '/settings/marketing', before.marketing)).body.error, 'use_marketing_settings');
  await setMarketing(w, { min_hours_between: 12, send_window_enabled: false });
  const after = await loadAll(w.db); const { marketing, ...othersAfter } = after;
  assert.deepEqual(othersAfter, others);                                                                           // orders, loyalty, wallet, store ... untouched
  assert.deepEqual([marketing.min_hours_between, marketing.send_window_enabled], [12, false]);
});

test('before migration 010 the shop works exactly as before and every marketing endpoint says "not ready"', async () => {
  const upTo009 = ['001_init.sql', '002_menu_structure.sql', '004_admin_security.sql', '005_staff_and_order_tracking.sql', '006_order_tracking.sql', '007_password_reset_and_order_time.sql', '008_loyalty.sql', '009_google_wallet.sql'];
  const w = await world({ migrations: upTo009 });
  assert.equal((await w.owner('GET', '/marketing/status')).body.ready, false);
  for (const [m, u] of [['GET', '/marketing/segments'], ['POST', '/marketing/customers/list'], ['GET', '/marketing/campaigns'], ['POST', '/marketing/consents']]) assert.equal((await w.owner(m, u, {})).statusCode, 503, u);
  assert.equal((await w.owner('GET', '/bootstrap')).body.features.marketing, false);
  const o = await w.order({ phone: '71123456', status: 'completed' }); assert.ok(o);                              // ordering and completing still work
  assert.equal((await startMarketingWorker({ db: w.db, marketing: w.svc, intervalMs: 1e9 }).tick()), null);
  const tables = ['orders', 'order_items', 'order_status_history', 'loyalty_accounts', 'loyalty_transactions', 'loyalty_redemptions', 'wallet_passes', 'admins', 'settings', 'products', 'product_sizes'];     // adding 010 changes no existing table
  const shape = async (db) => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, JSON.stringify((await db.query(`PRAGMA table_info(${t})`)).rows)])));
  const withTen = await world();
  assert.deepEqual(await shape(withTen.db), await shape(w.db));
});

test('the dashboard bootstrap reports whether marketing is ready (for the tab)', async () => {
  const w = await world();
  assert.equal((await w.owner('GET', '/bootstrap')).body.features.marketing, true);
  assert.equal((await w.mona('GET', '/bootstrap')).body.me.permissions.includes('marketing.view'), true);
  assert.equal((await w.ahmad('GET', '/bootstrap')).body.me.permissions.includes('marketing.view'), false);
});
