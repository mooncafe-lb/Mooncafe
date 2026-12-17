'use strict';
// REAL browser test (Chromium through Playwright): the real site files and the real public API, real scrolling, real layout.
// Run with:  node --test test/browser/tabs.browser.test.js     (needs Playwright + Chromium; skipped when they are not installed)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { startSite } = require('./site-server');

let playwright = null;
for (const p of ['playwright', '/opt/npm-tools/node_modules/playwright', '/home/claude/.npm-global/lib/node_modules/playwright']) { try { playwright = require(p); break; } catch (_) { /* try next */ } }
const chromePath = ['/opt/pw-browsers/chromium-1243/chrome-linux64/chrome', process.env.CHROME_PATH].find((p) => p && fs.existsSync(p));
const skip = !playwright || (!chromePath && !process.env.PLAYWRIGHT_BROWSERS_PATH) ? 'Playwright/Chromium not available here' : false;

const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 60)))));
const jump = async (page, y) => { await page.evaluate((top) => window.scrollTo({ top, behavior: 'instant' }), y); await settle(page); };
const activeTabs = (page) => page.evaluate(() => [...document.querySelectorAll('.tab.active')].map((t) => t.dataset.cat));
// is the section named by the highlighted tab really the one under the sticky tab bar? (45px tolerance at the boundary between two sections)
const tabIsRight = (page) => page.evaluate(() => {
  const tabs = document.querySelector('.tabs').getBoundingClientRect(); const a = document.querySelector('.tab.active');
  const p = document.querySelector(`.panel[data-cat="${a.dataset.cat}"]`).getBoundingClientRect();
  const atEnd = Math.ceil(scrollY + innerHeight) >= document.documentElement.scrollHeight - 2;
  return { ok: (p.top <= tabs.bottom + 45 && p.bottom >= tabs.bottom - 5) || (atEnd && !!document.querySelector(`.panel[data-cat="${a.dataset.cat}"]:last-child`)), top: Math.round(p.top), bottom: Math.round(p.bottom), tabsBottom: Math.round(tabs.bottom) };
});

async function open(t, { width, height, mobile, lang, touch }) {
  const site = await startSite();
  const browser = await playwright.chromium.launch({ executablePath: chromePath, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: !!mobile, hasTouch: !!touch, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(site.url, { waitUntil: 'load' });
  await page.waitForSelector('.tab');
  if (lang === 'en') { await page.click('.lang'); await page.waitForFunction(() => document.documentElement.lang === 'en'); }
  await settle(page);
  t.after(async () => { await browser.close(); await site.close(); });
  return { page, errors, site };
}
const sectionsTop = (page) => page.evaluate(() => [...document.querySelectorAll('.panel')].map((p) => ({ cat: p.dataset.cat, top: Math.round(p.getBoundingClientRect().top + scrollY) })));
const maxScroll = (page) => page.evaluate(() => document.documentElement.scrollHeight - innerHeight);

const CASES = [
  { name: 'phone 390px, Arabic (RTL)', width: 390, height: 844, mobile: true, touch: true, heavy: true },
  { name: 'small phone 320px, Arabic', width: 320, height: 640, mobile: true, touch: true },
  { name: 'phone 390px, English (LTR)', width: 390, height: 844, mobile: true, touch: true, lang: 'en', heavy: true },
  { name: 'laptop 1280px, English', width: 1280, height: 800, lang: 'en', heavy: true },
  { name: 'laptop 1280px, Arabic', width: 1280, height: 800 },
];

for (const c of CASES) {
  test(`REAL BROWSER ${c.name}: the highlighted tab always matches the section being viewed, down and up, without flicker`, { skip: skip || !c.heavy }, async (t) => {
    const { page, errors } = await open(t, c);
    const cats = (await sectionsTop(page)).map((s) => s.cat);
    assert.equal(cats.length, 5);
    assert.deepEqual(await activeTabs(page), [cats[0]]);
    const end = await maxScroll(page);
    const trace = (list) => list.filter((v, i) => i === 0 || v !== list[i - 1]);
    const mismatches = [];
    const down = []; const up = [];
    for (let y = 0; y <= end; y += 60) {                                  // slow scroll down, 60px at a time
      await jump(page, y); const a = await activeTabs(page); down.push(a[0]);
      const r = await tabIsRight(page); if (!r.ok) mismatches.push(`down y=${y}: tab ${a[0]} ${JSON.stringify(r)}`);
      assert.equal(a.length, 1, `exactly one tab is active at y=${y}`);
    }
    for (let y = end; y >= 0; y -= 60) {                                  // and back up
      await jump(page, y); const a = await activeTabs(page); up.push(a[0]);
      const r = await tabIsRight(page); if (!r.ok) mismatches.push(`up y=${y}: tab ${a[0]} ${JSON.stringify(r)}`);
    }
    assert.deepEqual(trace(down), cats, 'scrolling down visits every category once, in order (no flicker back and forth)');
    assert.deepEqual(trace(up), [...cats].reverse(), 'scrolling up visits every category once, in reverse order');
    assert.deepEqual(mismatches, []);
    assert.deepEqual(errors, []);
  });

  test(`REAL BROWSER ${c.name}: clicking a tab scrolls its section under the tab bar and the tab stays active`, { skip }, async (t) => {
    const { page } = await open(t, c);
    const cats = (await sectionsTop(page)).map((s) => s.cat);
    for (const cat of [cats[2], cats[4], cats[1], cats[3], cats[0]]) {
      await page.click(`.tab[data-cat="${cat}"]`);
      await page.waitForTimeout(1600);                                   // smooth scroll + the spy lock
      assert.deepEqual(await activeTabs(page), [cat], `after clicking ${cat}`);
      const geo = await page.evaluate((id) => {
        const p = document.querySelector(`.panel[data-cat="${id}"]`).getBoundingClientRect(); const tabs = document.querySelector('.tabs').getBoundingClientRect();
        return { top: Math.round(p.top), tabsBottom: Math.round(tabs.bottom), atEnd: Math.ceil(scrollY + innerHeight) >= document.documentElement.scrollHeight - 2 };
      }, cat);
      if (!geo.atEnd) assert.ok(geo.top >= geo.tabsBottom - 8 && geo.top <= geo.tabsBottom + 80, `section title is visible under the tabs (${JSON.stringify(geo)})`);
      await page.mouse.move(5, 5); await settle(page); await page.waitForTimeout(300);
      assert.deepEqual(await activeTabs(page), [cat], `still ${cat} a moment later`);
    }
  });

  test(`REAL BROWSER ${c.name}: clicking a far tab does not flick through the categories on the way`, { skip: skip || !c.heavy }, async (t) => {
    const { page } = await open(t, c);
    const cats = (await sectionsTop(page)).map((s) => s.cat); const seen = [];
    await page.click(`.tab[data-cat="${cats[4]}"]`);
    for (let i = 0; i < 70; i++) { const a = await activeTabs(page); if (a[0] !== seen[seen.length - 1]) seen.push(a[0]); await page.waitForTimeout(30); }
    assert.deepEqual(seen, [cats[4]], 'the tab goes straight to the clicked category');
    await page.click(`.tab[data-cat="${cats[0]}"]`); seen.length = 0;
    for (let i = 0; i < 70; i++) { const a = await activeTabs(page); if (a[0] !== seen[seen.length - 1]) seen.push(a[0]); await page.waitForTimeout(30); }
    assert.deepEqual(seen, [cats[0]]);
  });

  test(`REAL BROWSER ${c.name}: the active tab is kept inside the visible part of the tab strip`, { skip }, async (t) => {
    const { page } = await open(t, c);
    const tops = await sectionsTop(page); const bad = [];
    for (const s of tops) {
      await jump(page, Math.max(0, s.top - 120)); await page.waitForTimeout(700);
      const r = await page.evaluate(() => { const a = document.querySelector('.tab.active').getBoundingClientRect(); const s = document.querySelector('.tabs').getBoundingClientRect(); return { left: a.left - s.left, right: s.right - a.right }; });
      if (r.left < -1 || r.right < -1) bad.push(`cat ${s.cat}: ${JSON.stringify(r)}`);
    }
    assert.deepEqual(bad, []);
  });
}

test('REAL BROWSER laptop: real mouse-wheel scrolling moves the highlight too', { skip }, async (t) => {
  const { page } = await open(t, { width: 1280, height: 800, lang: 'en' });
  const cats = (await sectionsTop(page)).map((s) => s.cat); const seen = [];
  await page.mouse.move(640, 400);
  for (let i = 0; i < 90; i++) { await page.mouse.wheel(0, 100); await page.waitForTimeout(40); const a = await activeTabs(page); if (a[0] !== seen[seen.length - 1]) seen.push(a[0]); }
  await page.waitForTimeout(500);
  assert.deepEqual(seen.filter((v, i) => seen.indexOf(v) === i), cats);
});

test('REAL BROWSER phone: a real finger swipe (touch events) moves the highlight', { skip }, async (t) => {
  const { page } = await open(t, { width: 390, height: 844, mobile: true, touch: true });
  const cdp = await page.context().newCDPSession(page); const cats = (await sectionsTop(page)).map((s) => s.cat); const seen = [];
  for (let i = 0; i < 9; i++) {
    let y = 700; const x = 200;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let k = 0; k < 20; k++) { y -= 30; await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] }); await new Promise((r) => setTimeout(r, 16)); }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(350); const a = await activeTabs(page); if (a[0] !== seen[seen.length - 1]) seen.push(a[0]);
  }
  assert.deepEqual(seen, cats.slice(0, seen.length)); assert.ok(seen.length >= 4, `the swipes moved through ${seen.length} categories`);
  for (let i = 0; i < 9; i++) {                                                  // and back up with the finger moving down
    let y = 200; const x = 200;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let k = 0; k < 20; k++) { y += 30; await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] }); await new Promise((r) => setTimeout(r, 16)); }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(350);
  }
  assert.deepEqual(await activeTabs(page), [cats[0]]);
});

// ---- why the earlier fix may not have reached the customers: the browser kept app.js for an hour
const BUG_MARKER = "window.__tabsCode = 'v';";
test('REAL BROWSER: a script change reaches the customer at once with the current caching rule, but not with the old 1-hour rule', { skip }, async (t) => {
  const os = require('os'); const path = require('path');
  const { PUBLIC } = require('./site-server');
  const results = {};
  for (const cache of ['legacy', 'production']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `mc-public-${cache}-`)); fs.cpSync(PUBLIC, dir, { recursive: true });
    const appFile = path.join(dir, 'js', 'app.js'); const original = fs.readFileSync(appFile, 'utf8');
    fs.writeFileSync(appFile, `${BUG_MARKER.replace("'v'", "'old'")}\n${original}`);
    const site = await startSite({ publicDir: dir, cache });
    // no page.route() here: request interception switches the browser cache off, and the cache is exactly what this test is about
    const browser = await playwright.chromium.launch({ executablePath: chromePath, args: ['--no-sandbox', '--host-resolver-rules=MAP fonts.googleapis.com 127.0.0.1, MAP fonts.gstatic.com 127.0.0.1'] });
    const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    await page.goto(site.url); await page.waitForSelector('.tab');
    const first = await page.evaluate(() => window.__tabsCode);
    fs.writeFileSync(appFile, `${BUG_MARKER.replace("'v'", "'new'")}\n${original}`);                 // "deploy" a new version
    await page.goto(`${site.url}/?visit=2`); await page.waitForSelector('.tab');                          // the customer comes back to the site (a normal visit, not a forced reload)
    results[cache] = [first, await page.evaluate(() => window.__tabsCode)];
    await browser.close(); await site.close();
  }
  assert.deepEqual(results.legacy, ['old', 'old'], 'with a 1-hour cache the customer keeps running the old script');
  assert.deepEqual(results.production, ['old', 'new'], 'with the current rule the new script is used straight away');
});
