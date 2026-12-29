'use strict';
// The REAL Marketing tab (public/admin/marketing.js) in a fake browser, against the real routers and a database built from the real migrations.
const test = require('node:test');
const assert = require('node:assert/strict');
const { world, dispatch, PW } = require('./helpers/marketing-world');
const { marketingFor } = require('../server/lib/marketing/worker');
const { createPublicRouter } = require('../server/lib/publicRouter');
const { createAdminRouter } = require('../server/lib/adminRouter');
const { installDom, all, byClass, byTag, withText, flush, type } = require('./helpers/fake-dom');

const config = { sessionSecret: 's'.repeat(40), setupToken: 'setup-token-123', isProd: false };
let run = 0;
async function boot(db, lang = 'ar') {
  const pub = createPublicRouter({ db, config }); const adm = createAdminRouter({ db, config }); const jar = {};
  const fetchImpl = async (url, opts = {}) => {
    const isAdmin = url.startsWith('/api/admin'); const router = isAdmin ? adm : pub;
    const body = typeof opts.body === 'string' ? JSON.parse(opts.body) : opts.body;
    const res = await dispatch(router, { method: opts.method || 'GET', url: url.slice(isAdmin ? 10 : 4), body, headers: opts.headers || {}, cookies: { ...jar } });
    if (res.cookiesSet.mc_session) jar.mc_session = res.cookiesSet.mc_session.value;
    if (res.cleared) delete jar.mc_session;
    return { ok: res.statusCode < 400, status: res.statusCode, json: async () => JSON.parse(JSON.stringify(res.body === undefined ? null : res.body)) };
  };
  const dom = installDom({ fetchImpl }); dom.root.setAttribute('id', 'admin'); dom.win.confirm = () => true;
  const core = await import('../public/admin/core.js'); core.closeSheet(); Object.assign(core.state, { admin: null, data: null, lang });
  const app = await import(`../public/admin/admin.js?run=${++run}`); await app.ready;
  return { dom, root: dom.root, core };
}
const byId = (el, id) => all(el, (n) => n.attrs && n.attrs.get('id') === id)[0];
const act = (el, name) => (el ? all(el, (n) => n.dataset && n.dataset.act === name)[0] : undefined);
const sub = (el, name) => all(el, (n) => n.dataset && n.dataset.sub === name)[0];
const fieldOf = (el, label) => all(el, (n) => n.classList.contains('field') && n.children[0] && n.children[0].tagName === 'LABEL' && n.children[0].textContent === label)[0];
const inputOf = (el, label) => fieldOf(el, label).children[1];
const until = async (cond, ms = 15000) => { const t0 = Date.now(); while (!cond()) { if (Date.now() - t0 > ms) throw new Error('timed out waiting for the screen'); await flush(10); } };
const tab = (root, key) => byClass(root, 'tab').find((t) => t.dataset.tab === key);
const sheetEl = (dom) => byClass(dom.doc.body, 'sheet')[0];
const signIn = async (root, login) => { await until(() => byTag(root, 'input').length >= 2); const i = byTag(root, 'input'); type(i[0], login); type(i[1], PW); all(root, (n) => n.tagName === 'BUTTON' && n.classList.contains('wide'))[0].click(); await until(() => byClass(root, 'tab').length > 0); };

async function shop() {
  const w = await world();
  for (const [i, p] of ['71000001', '71000002', '71000003'].entries()) { await w.order({ phone: p, name: `Customer Number${i + 1}`, daysAgo: 5 + i }); await w.optIn(p); }
  await w.order({ phone: '71000004', name: 'No Consent', daysAgo: 4 });
  await w.order({ phone: '71000005', name: 'Opted Out', daysAgo: 4 }); await w.optIn('71000005'); await w.optOut('71000005');
  await w.owner('PUT', '/marketing/settings', { ...(await w.svc.settings()), send_window_enabled: false });          // the worker below uses the real clock: no window, so the test never depends on the hour
  return w;
}
async function open(login, lang = 'ar') {
  const w = await shop(); const ctx = await boot(w.db, lang); await signIn(ctx.root, login);
  tab(ctx.root, 'marketing').click(); await until(() => byId(ctx.root, 'mk-pane'));
  return { w, ...ctx };
}
const SIM = 'لم تُرسل أي رسالة فعلياً';

test('the Marketing tab: Super Admin and Manager see it, Staff do not; the "nothing is really sent" banner is always there', async () => {
  const { root } = await open('owner@moon.cafe');
  assert.ok(root.textContent.includes(SIM)); assert.ok(all(root, (n) => n.dataset && n.dataset.sim === 'true').length >= 1);
  assert.deepEqual(byClass(byId(root, 'mk-nav'), 'btn').map((b) => b.dataset.sub), ['customers', 'segments', 'campaigns', 'consent', 'settings', 'audit']);
  for (const s of ['segments', 'campaigns', 'consent', 'settings', 'audit']) { sub(root, s).click(); await until(() => byId(root, 'mk-pane').textContent.length > 0); assert.ok(root.textContent.includes(SIM), `banner missing on ${s}`); }
  const m = await open('mona'); assert.deepEqual(byClass(byId(m.root, 'mk-nav'), 'btn').map((b) => b.dataset.sub), ['customers', 'segments', 'campaigns', 'consent']);
  const st = await shop(); const sctx = await boot(st.db); await signIn(sctx.root, 'ahmad'); assert.equal(tab(sctx.root, 'marketing'), undefined);
});

test('customers: the list shows masked numbers only; the card shows the full number; search and segment filter work', async () => {
  const { root, dom } = await open('owner@moon.cafe');
  await until(() => byClass(root, 'mk-row').length === 5);
  const list = byId(root, 'mk-list').textContent;
  assert.ok(!/\d{7,}/.test(list), 'a full phone number is shown in the list'); assert.ok(list.includes('+961 71 ••• 001') && list.includes('Customer Number1'));
  assert.ok(byId(root, 'mk-total').textContent.includes('5'));
  type(inputOf(root, 'بحث بالاسم أو الهاتف'), '71000002'); byId(root, 'mk-search-btn').click(); await until(() => byClass(root, 'mk-row').length === 1);
  byClass(root, 'mk-row')[0].click(); await until(() => byId(dom.doc.body, 'mk-card-phone'));
  assert.equal(byId(dom.doc.body, 'mk-card-phone').textContent, '+96171000002');                                      // the only place a full number appears
  assert.ok(sheetEl(dom).textContent.includes('مشترك') && sheetEl(dom).textContent.includes('سجل الطلبات'));
});

test('consent in the card: the Manager can only stop messages; the Super Admin records a subscription with evidence', async () => {
  const m = await open('mona'); await until(() => byClass(m.root, 'mk-row').length === 5);
  byClass(m.root, 'mk-row').find((r) => r.textContent.includes('Customer Number1')).click(); await until(() => byId(m.dom.doc.body, 'mk-card'));
  assert.ok(act(sheetEl(m.dom), 'opt-out')); assert.equal(act(sheetEl(m.dom), 'opt-in'), undefined);
  act(sheetEl(m.dom), 'opt-out').click(); await until(() => byId(m.dom.doc.body, 'mk-card') && sheetEl(m.dom).textContent.includes('ألغى الاشتراك') && !act(sheetEl(m.dom), 'opt-out'));
  assert.equal(await m.w.svc.segmentCounts().then((c) => c.find((s) => s.segment === 'opted_in').consented), 2);        // effective at once
  const o = await open('owner@moon.cafe'); await until(() => byClass(o.root, 'mk-row').length === 5);
  byClass(o.root, 'mk-row').find((r) => r.textContent.includes('No Consent')).click(); await until(() => act(sheetEl(o.dom), 'opt-in'));
  assert.equal(act(sheetEl(o.dom), 'opt-out'), undefined);
  act(sheetEl(o.dom), 'opt-in').click(); await until(() => sheetEl(o.dom).textContent.includes('مطلوب') || sheetEl(o.dom).textContent.includes('غير صالحة') || byClass(sheetEl(o.dom), 'err').some((e) => e.textContent));
  assert.equal((await o.w.svc.segmentCounts()).find((s) => s.segment === 'opted_in').consented, 3);                       // refused: no evidence given
  type(byTag(sheetEl(o.dom), 'textarea')[0], 'Customer wrote "اشتراك" from this number on 2026-12-20 at 10:15');
  act(sheetEl(o.dom), 'opt-in').click(); await until(async () => false, 1).catch(() => {}); await until(() => sheetEl(o.dom) && sheetEl(o.dom).textContent.includes('Customer wrote'));
  assert.equal((await o.w.svc.segmentCounts()).find((s) => s.segment === 'opted_in').consented, 4);
});

test('segments: the three numbers per segment and a shortcut to the customers', async () => {
  const { root } = await open('owner@moon.cafe'); sub(root, 'segments').click(); await until(() => byClass(root, 'mk-seg').length === 7);
  const opted = all(root, (n) => n.dataset && n.dataset.segment === 'opted_in')[0].textContent;
  assert.ok(opted.includes('المؤهلون الآن: 3') && opted.includes('لديهم موافقة: 3'));
  withText(all(root, (n) => n.dataset && n.dataset.segment === 'all')[0], 'عرض الزبائن', 'button')[0].click(); await until(() => byId(root, 'mk-list'));
  await until(() => byClass(root, 'mk-row').length === 5);
});

test('a campaign from draft to a SIMULATED report: preview, confirmation, run, report - always marked as a test', async () => {
  const { w, root, dom } = await open('owner@moon.cafe'); sub(root, 'campaigns').click(); await until(() => byId(root, 'mk-new'));
  byId(root, 'mk-new').click(); await until(() => sheetEl(dom));
  const sh = sheetEl(dom); assert.ok(sh.textContent.includes(SIM));                                              // banner inside the campaign window too
  type(inputOf(sh, 'اسم الحملة'), 'عرض الشتاء'); type(byTag(sh, 'textarea')[0], 'مرحباً {name}! عندك {points} نقطة');
  act(sh, 'confirm').click(); await until(() => sh.textContent.includes('اضغط «معاينة» أولاً'));                  // no confirmation without a preview
  act(sh, 'preview').click(); await until(() => byId(sh, 'mk-eligible'));
  assert.ok(byId(sh, 'mk-eligible').textContent.includes('3')); assert.ok(byId(sh, 'mk-preview').textContent.includes('+961 71 •••'));
  assert.ok(!/\+96171\d{6}/.test(byId(sh, 'mk-preview').textContent));
  act(sh, 'confirm').click(); await until(() => byClass(root, 'mk-row').length === 1);
  const row = byClass(root, 'mk-row')[0]; assert.ok(row.textContent.includes('مجدولة') && row.textContent.includes('عرض الشتاء'));
  const r = await marketingFor(w.db).campaigns.runDue(); assert.equal(r.simulated_sent, 3);                    // the (simulated) worker
  sub(root, 'campaigns').click(); await until(() => byClass(root, 'mk-row')[0] && byClass(root, 'mk-row')[0].textContent.includes('اكتملت (تجريبي)'));
  byClass(root, 'mk-row')[0].click(); await until(() => byId(dom.doc.body, 'mk-report'));
  const report = sheetEl(dom).textContent;
  assert.ok(report.includes(SIM) && report.includes('محاكاة') && report.includes('لم تُرسل أي رسالة حقيقية'));
  assert.ok(!/(تم التسليم|سُلّمت للزبون|تم الإرسال بنجاح|Delivered)/.test(report.replace('لا توجد حالة «سُلّمت» أو «قُرئت»', '')));     // never presented as a real send
  assert.ok(!/\+96171\d{6}/.test(report) && report.includes('+961 71 •••'));
  assert.equal(act(sheetEl(dom), 'cancel'), undefined);                                                        // a finished campaign cannot be cancelled
});

test('a Manager reads campaigns and reports but cannot create, confirm or cancel', async () => {
  const o = await open('owner@moon.cafe'); sub(o.root, 'campaigns').click(); await until(() => byId(o.root, 'mk-new'));
  byId(o.root, 'mk-new').click(); await until(() => sheetEl(o.dom)); type(inputOf(sheetEl(o.dom), 'اسم الحملة'), 'للمدير'); type(byTag(sheetEl(o.dom), 'textarea')[0], 'نص الحملة');
  act(sheetEl(o.dom), 'save').click(); await until(() => byClass(o.root, 'mk-row').length === 1 || byClass(sheetEl(o.dom), 'err').some((e) => e.textContent));
  assert.deepEqual(byClass(sheetEl(o.dom), 'err').map((e) => e.textContent).filter(Boolean), []);
  const m = await boot(o.w.db); await signIn(m.root, 'mona'); tab(m.root, 'marketing').click(); await until(() => byId(m.root, 'mk-pane')); sub(m.root, 'campaigns').click();
  try { await until(() => byClass(m.root, 'mk-row').length === 1, 3000); } catch (e) { throw new Error(`${e.message}: ${m.root.textContent.slice(0, 500)}`); }
  assert.equal(byId(m.root, 'mk-new'), undefined);
  byClass(m.root, 'mk-row')[0].click(); await until(() => sheetEl(m.dom)); assert.equal(act(sheetEl(m.dom), 'confirm'), undefined); assert.equal(act(sheetEl(m.dom), 'cancel'), undefined);
});

test('settings are saved and validated; the audit list and the ledger check are for the Super Admin', async () => {
  const { w, root } = await open('owner@moon.cafe'); sub(root, 'settings').click(); await until(() => byId(root, 'mk-settings'));
  type(inputOf(root, 'إلى (HH:MM)'), '23:30'); act(root, 'save-settings').click(); await until(async () => false, 1).catch(() => {});
  await until(() => true); await flush(60); assert.equal((await w.svc.settings()).send_window_end, '23:30');
  type(inputOf(root, 'من (HH:MM)'), '25:00'); act(root, 'save-settings').click(); await until(() => byClass(byId(root, 'mk-settings'), 'err').some((e) => e.textContent));
  assert.equal((await w.svc.settings()).send_window_start, '09:00');
  sub(root, 'consent').click(); await until(() => act(root, 'verify-chain')); act(root, 'verify-chain').click(); await until(() => byId(root, 'mk-chain-result').textContent.includes('سليم'));
  sub(root, 'audit').click(); await until(() => byId(root, 'mk-pane').textContent.includes('تغيير إعدادات التسويق'));
});

test('English: labels, statuses and the banner', async () => {
  const { root } = await open('owner@moon.cafe', 'en');
  assert.ok(root.textContent.includes('TEST MODE: no message was actually sent.')); sub(root, 'segments').click(); await until(() => byClass(root, 'mk-seg').length === 7);
  assert.ok(byId(root, 'mk-pane').textContent.includes('Eligible now') && byId(root, 'mk-pane').textContent.includes('With marketing consent'));
});

test('before migration 010 the tab explains that marketing is not ready and offers nothing', async () => {
  const w = await world({ migrations: ['001_init.sql', '002_menu_structure.sql', '004_admin_security.sql', '005_staff_and_order_tracking.sql', '006_order_tracking.sql', '007_password_reset_and_order_time.sql', '008_loyalty.sql', '009_google_wallet.sql'] });
  const ctx = await boot(w.db); await signIn(ctx.root, 'owner@moon.cafe'); tab(ctx.root, 'marketing').click(); await until(() => byId(ctx.root, 'mk-not-ready'));
  assert.equal(byId(ctx.root, 'mk-nav'), undefined); assert.ok(ctx.root.textContent.includes(SIM));
});
