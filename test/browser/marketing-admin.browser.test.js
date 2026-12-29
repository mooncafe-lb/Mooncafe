'use strict';
// REAL BROWSER (Chromium via Playwright) on phone-sized screens: the Marketing tab of the real dashboard, the real admin API, SIMULATED sending only.
// Run with:  node --test test/browser/marketing-admin.browser.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { startSite } = require('./site-server');
const auth = require('../../server/lib/auth');
const orders = require('../../server/lib/orders');
const { loadAll, save } = require('../../server/lib/settings');
const { marketingFor } = require('../../server/lib/marketing/worker');

let playwright = null;
for (const p of ['playwright', '/opt/npm-tools/node_modules/playwright', '/home/claude/.npm-global/lib/node_modules/playwright']) { try { playwright = require(p); break; } catch (_) { /* next */ } }
const chromePath = ['/opt/pw-browsers/chromium-1243/chrome-linux64/chrome', process.env.CHROME_PATH].find((p) => p && fs.existsSync(p));
const skip = !playwright || !chromePath ? 'Playwright/Chromium not available here' : false;
const OWNER = { id: 1, name: 'Rita Owner', role: 'super_admin' };
const LONG_NAME = 'Maria-Magdalena Alexandropoulou-Karamanoukian of Sibline';

async function open(t, { width = 390, height = 780 } = {}) {
  const config = { sessionSecret: 's'.repeat(40), setupToken: 'setup-token-123', isProd: false };
  const site = await startSite({ admin: { config } });
  const db = site.db;
  await auth.setupFirstAdmin(db, config, { token: 'setup-token-123', email: 'owner@moon.cafe', full_name: 'Rita Owner', password: 'correct horse battery' });
  const mango = (await db.query("SELECT p.id, s.id AS sid FROM products p JOIN product_sizes s ON s.product_id=p.id WHERE p.name_en='Mango' AND s.name_en='Large'")).rows[0];
  const svc = marketingFor(db);
  for (const [i, name] of [LONG_NAME, 'Karim Nader', 'Layla Khoury'].entries()) {
    const phone = `7100000${i + 1}`;
    const r = await orders.createOrder(db, await loadAll(db), { customer_name: name, phone, fulfillment: 'pickup', items: [{ product_id: mango.id, size_id: mango.sid, quantity: 1 }] }, new Date(), { tracking: true, baseUrl: site.url });
    await orders.updateOrderStatus(db, r.internal_id, 'completed', '', OWNER);
    await svc.recordConsent({ phone, action: 'opt_in', source: 'whatsapp_message', evidence: 'Customer wrote "اشتراك" from this number on 2026-12-20' }, OWNER);
  }
  await save(db, 'marketing', { ...(await svc.settings()), send_window_enabled: false });                           // the worker below must not depend on the hour of the day
  const browser = await playwright.chromium.launch({ executablePath: chromePath, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  page.on('dialog', (d) => d.accept());
  const errors = []; page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.goto(`${site.url}/admin/`); await page.waitForSelector('input');
  await page.addStyleTag({ content: 'html{scroll-behavior:auto !important}' });                                        // (test only) no animated scrolling
  const inputs = await page.$$('input'); await inputs[0].fill('owner@moon.cafe'); await inputs[1].fill('correct horse battery'); await page.click('button.btn.wide');
  await page.waitForSelector('.tab[data-tab="marketing"]'); await page.click('.tab[data-tab="marketing"]'); await page.waitForSelector('#mk-pane');
  t.after(async () => { await browser.close(); await site.close(); });
  return { page, errors, svc, site };
}
const widthOk = (page) => page.evaluate(() => { const wide = []; for (const el of document.querySelectorAll('body *')) { if (el.closest('nav.tabs')) continue; const b = el.getBoundingClientRect(); if (b.width > 0 && (b.right > innerWidth + 1 || b.left < -1)) wide.push(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${String(el.className).slice(0, 30)}`); } return { innerWidth, scrollWidth: document.documentElement.scrollWidth, wide }; });

for (const width of [390, 360]) {
  test(`REAL BROWSER phone ${width}px: the Marketing tab (test banner, customer list with a long name, segments) never widens the page`, { skip }, async (t) => {
    const { page, errors } = await open(t, { width });
    await page.waitForFunction(() => document.querySelectorAll('.mk-row').length === 3);
    let m = await widthOk(page); assert.equal(m.innerWidth, width, `page widened to ${m.innerWidth}`); assert.ok(m.scrollWidth <= width); assert.deepEqual(m.wide, []);
    const banner = await page.evaluate(() => { const b = document.querySelector('[data-sim="true"]').getBoundingClientRect(); return { visible: b.top >= 0 && b.bottom <= innerHeight, text: document.querySelector('[data-sim="true"]').textContent }; });
    assert.ok(banner.visible && banner.text.includes('لم تُرسل أي رسالة فعلياً'));
    const list = await page.textContent('#mk-list'); assert.ok(list.includes(LONG_NAME) && !/\d{7,}/.test(list));                    // long name shown, numbers masked
    await page.click('[data-sub="segments"]'); await page.waitForSelector('.mk-seg'); m = await widthOk(page); assert.equal(m.innerWidth, width); assert.deepEqual(m.wide, []);
    await page.click('[data-sub="settings"]'); await page.waitForSelector('#mk-settings'); m = await widthOk(page); assert.equal(m.innerWidth, width); assert.deepEqual(m.wide, []);
    assert.deepEqual(errors, []);
  });

  test(`REAL BROWSER phone ${width}px: a campaign from the editor to a simulated report, always marked as a test`, { skip }, async (t) => {
    const { page, errors, svc } = await open(t, { width });
    await page.click('[data-sub="campaigns"]'); await page.waitForSelector('#mk-new'); await page.click('#mk-new'); await page.waitForSelector('.sheet [data-act="preview"]');
    await page.fill('.sheet input[type="text"]', 'Winter offer'); await page.fill('.sheet textarea', 'مرحباً {name}! خصم 20% اليوم');
    await page.click('.sheet [data-act="preview"]'); await page.waitForSelector('#mk-eligible');
    const sheet = await page.evaluate(() => ({ text: document.querySelector('.sheet').textContent, sim: document.querySelectorAll('.sheet [data-sim="true"]').length, eligible: document.querySelector('#mk-eligible').textContent }));
    assert.ok(sheet.sim >= 1 && sheet.text.includes('لم تُرسل أي رسالة فعلياً')); assert.ok(sheet.eligible.includes('3')); assert.ok(!/\+96171\d{6}/.test(sheet.text) && sheet.text.includes('+961 71 •••'));
    let m = await widthOk(page); assert.equal(m.innerWidth, width, 'the campaign window widened the page'); assert.deepEqual(m.wide, []);
    await page.click('.sheet [data-act="confirm"]'); await page.waitForFunction(() => !document.querySelector('.sheet') && document.querySelectorAll('.mk-row').length === 1);
    const run = await svc.campaigns.runDue(); assert.equal(run.simulated_sent, 3);
    await page.click('[data-sub="campaigns"]'); await page.waitForFunction(() => document.querySelector('.mk-row') && document.querySelector('.mk-row').textContent.includes('اكتملت (تجريبي)'));
    await page.click('.mk-row'); await page.waitForSelector('#mk-report');
    const report = await page.evaluate(() => document.querySelector('.sheet').textContent);
    assert.ok(report.includes('محاكاة') && report.includes('لم تُرسل أي رسالة حقيقية') && !/(تم التسليم|سُلّمت للزبون|Delivered)/.test(report));
    m = await widthOk(page); assert.equal(m.innerWidth, width); assert.deepEqual(m.wide, []);
    assert.deepEqual(errors, []);
  });
}
