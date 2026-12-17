'use strict';
// REAL browser test (Chromium through Playwright): the real dashboard on a phone-sized screen, the real admin API, a SIMULATED Google.
// Run with:  node --test test/browser/wallet-admin.browser.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { startSite } = require('./site-server');
const auth = require('../../server/lib/auth');
const { setSetting } = require('../helpers/fixtures');
const { fakeGoogle, testPrivatePem } = require('../helpers/fake-google');
const { createWallet } = require('../../server/lib/wallet/service');

let playwright = null;
for (const p of ['playwright', '/opt/npm-tools/node_modules/playwright', '/home/claude/.npm-global/lib/node_modules/playwright']) { try { playwright = require(p); break; } catch (_) { /* next */ } }
const chromePath = ['/opt/pw-browsers/chromium-1243/chrome-linux64/chrome', process.env.CHROME_PATH].find((p) => p && fs.existsSync(p));
const skip = !playwright || !chromePath ? 'Playwright/Chromium not available here' : false;

// a REAL-LENGTH service-account address (the long address in the status list is what used to make the page wider than the phone)
const LONG_EMAIL = 'moon-cafe-wallet-service@moon-cafe-wallet.iam.gserviceaccount.com';
const ENV = { GOOGLE_WALLET_ISSUER_ID: '3388000000023244414', GOOGLE_WALLET_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: LONG_EMAIL, private_key: testPrivatePem }) };

async function open(t, { width = 390, height = 844, env = ENV, google = fakeGoogle() } = {}) {
  const config = { sessionSecret: 's'.repeat(40), setupToken: 'setup-token-123', isProd: false };
  const site = await startSite({ admin: { config }, wallet: (db) => createWallet({ db, config, env, fetchImpl: google.fetch }) });
  await auth.setupFirstAdmin(site.db, config, { token: 'setup-token-123', email: 'owner@moon.cafe', full_name: 'Rita Owner', password: 'correct horse battery' });
  await setSetting(site.db, 'loyalty', { enabled: true, earn_points: 1, per_lbp: 100000, require_verified_phone: true, rewards: [] });
  const browser = await playwright.chromium.launch({ executablePath: chromePath, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  const errors = []; page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  const wallet = []; page.on('response', (r) => { if (r.url().includes('/api/admin/wallet/')) wallet.push({ url: r.url().replace(site.url, ''), status: r.status() }); });
  await page.goto(`${site.url}/admin/`); await page.waitForSelector('input');
  await page.addStyleTag({ content: 'html{scroll-behavior:auto !important}' });                       // (test only) no animated scrolling: Playwright measures positions while it scrolls
  const inputs = await page.$$('input'); await inputs[0].fill('owner@moon.cafe'); await inputs[1].fill('correct horse battery'); await page.click('button.btn.wide');
  await page.waitForSelector('.tab'); await page.click('.tab[data-tab="loyalty"]'); await page.waitForSelector('#wal-settings');
  await page.waitForFunction(() => document.querySelectorAll('#wal-status li').length >= 3);                       // the status list has loaded
  t.after(async () => { await browser.close(); await site.close(); });
  return { page, errors, wallet, google, site };
}
const result = (page) => page.evaluate(() => { const el = document.querySelector('#wal-info'); if (!el || getComputedStyle(el).display === 'none') return null; const b = el.getBoundingClientRect(); return { cls: el.className, text: el.textContent.replace(/\s+/g, ' ').trim(), onScreen: b.top >= 0 && b.bottom <= innerHeight, top: Math.round(b.top) }; });
const tapAction = async (page, act) => { await page.locator(`#wal-settings [data-act="${act}"]`).click(); await page.waitForFunction(() => { const el = document.querySelector('#wal-info'); return el && getComputedStyle(el).display !== 'none' && !el.classList.contains('busy'); }); };

for (const width of [390, 360]) {
  test(`REAL BROWSER phone ${width}px: the Wallet box does not make the page wider than the screen (long service-account address wraps)`, { skip }, async (t) => {
    const { page, errors } = await open(t, { width, height: 780 });
    const m = await page.evaluate(() => { const wide = []; for (const el of document.querySelectorAll('body *')) { if (el.closest('nav.tabs')) continue; /* the tab strip scrolls inside itself */ const b = el.getBoundingClientRect(); if (b.width > 0 && (b.right > innerWidth + 1 || b.left < -1)) wide.push(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}`); } return { innerWidth, scrollWidth: document.documentElement.scrollWidth, wide }; });
    assert.equal(m.innerWidth, width, `the page layout was widened to ${m.innerWidth}px`);
    assert.ok(m.scrollWidth <= width, `scrollWidth ${m.scrollWidth} > ${width}`); assert.deepEqual(m.wide, []);
    assert.ok((await page.textContent('#wal-status')).includes(LONG_EMAIL));                                    // the address is still shown in full
    assert.deepEqual(errors, []);
  });

  test(`REAL BROWSER phone ${width}px: Check Connection - a real tap sends the request and the answer shows up under the button`, { skip }, async (t) => {
    const { page, errors, wallet } = await open(t, { width, height: 780 });
    await tapAction(page, 'wal-check');
    assert.deepEqual(wallet.filter((w) => w.url.includes('check')), [{ url: '/api/admin/wallet/check', status: 200 }]);   // the request really reached the server
    const r = await result(page);
    assert.match(r.cls, /\bok\b/); assert.ok(r.onScreen, `the answer is off screen (top=${r.top}px)`); assert.ok(r.text.includes('✓'));
    assert.deepEqual(errors, []);
  });
}

test('REAL BROWSER phone: when Google refuses, the dashboard shows Google\'s HTTP status and message', { skip }, async (t) => {
  const google = fakeGoogle(); google.mode.denied = true;
  const { page } = await open(t, { google });
  await tapAction(page, 'wal-check'); const r = await result(page);
  assert.match(r.cls, /\bbad\b/); assert.ok(r.onScreen); assert.ok(r.text.includes('HTTP 403') && r.text.includes('The caller does not have permission'), r.text);
});

test('REAL BROWSER phone: Sync Card Design shows the real HTTP status and Google\'s message instead of a vague sentence', { skip }, async (t) => {
  const google = fakeGoogle(); google.mode.fail = 400;
  const { page, wallet, errors } = await open(t, { google });
  await tapAction(page, 'wal-sync'); const r = await result(page);
  assert.deepEqual(wallet.filter((w) => w.url.includes('sync')), [{ url: '/api/admin/wallet/sync-class', status: 200 }]);
  assert.match(r.cls, /\bbad\b/); assert.ok(r.onScreen); assert.ok(r.text.includes('HTTP 400') && r.text.includes('Creating the class failed (400): Backend error'), r.text);
  assert.ok(!/Something went wrong|حدث خطأ/.test(r.text));
  google.mode.fail = null; await tapAction(page, 'wal-sync'); const ok = await result(page);
  assert.match(ok.cls, /\bok\b/); assert.equal(google.classes.size, 1);                                       // and the same button works once Google accepts
  assert.deepEqual(errors, []);
});

test('REAL BROWSER phone: without the Render variables the answer names exactly what is missing', { skip }, async (t) => {
  const { page } = await open(t, { env: {} });
  await tapAction(page, 'wal-check'); const r = await result(page);
  assert.match(r.cls, /\bbad\b/); assert.ok(r.onScreen); assert.ok(r.text.includes('GOOGLE_WALLET_ISSUER_ID'), r.text);
  await tapAction(page, 'wal-sync'); const s = await result(page); assert.match(s.cls, /\bbad\b/); assert.ok(s.text.includes('missing_issuer_id') || s.text.includes('GOOGLE_WALLET_ISSUER_ID'), s.text);
});
