'use strict';
// The optional "subscribe to offers" note on My points: a plain WhatsApp link. Viewing the page or tapping the link records NOTHING.
const test = require('node:test');
const assert = require('node:assert/strict');
const { world, dispatch } = require('./helpers/marketing-world');
const { createPublicRouter } = require('../server/lib/publicRouter');
const { setSetting } = require('./helpers/fixtures');
const { installDom, all, byTag, flush } = require('./helpers/fake-dom');

const byId = (el, id) => all(el, (n) => n.attrs && n.attrs.get('id') === id)[0];
let run = 0;
async function page(lang) {
  const w = await world(); await setSetting(w.db, 'loyalty', { enabled: true, earn_points: 1, per_lbp: 100000, require_verified_phone: true, rewards: [] });
  await w.loyaltyAccount('+96171123456', 6, 'Sara'); await w.order({ phone: '71123456', name: 'Sara' });
  const token = (await w.db.query('SELECT tracking_token FROM orders')).rows[0].tracking_token;
  const pub = createPublicRouter({ db: w.db, config: w.config }); const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    const r = await dispatch(pub, { method: opts.method || 'GET', url: url.replace(/^\/api/, ''), body: opts.body ? JSON.parse(opts.body) : undefined });
    calls.push(`${opts.method || 'GET'} ${url}`); return { ok: r.statusCode < 400, status: r.statusCode, json: async () => JSON.parse(JSON.stringify(r.body === undefined ? null : r.body)) };
  };
  const dom = installDom({ fetchImpl, path: '/loyalty', storage: { mc_order_token: token, ...(lang ? { mc_lang: lang } : {}) } });
  const mod = await import(`../public/js/loyalty.js?run=${++run}`); await mod.ready;
  return { w, dom, calls };
}

test('the page tells the customer how to subscribe, with a WhatsApp link; nothing is recorded by viewing or tapping it', async () => {
  const { w, dom, calls } = await page();
  const box = byId(dom.root, 'loy-offers'); assert.ok(box);
  assert.ok(box.textContent.includes('اشتراك') && box.textContent.includes('الطلب وحده لا يعني الاشتراك'), box.textContent);
  const link = byId(dom.root, 'loy-offers-link');
  assert.equal(link.getAttribute('href'), `https://wa.me/96178964984?text=${encodeURIComponent('اشتراك')}`);
  assert.equal(byTag(box, 'input').length + byTag(box, 'form').length + byTag(box, 'button').length, 0);          // no checkbox, no form, no button that could submit anything
  link.click(); await flush(30);
  assert.ok(calls.every((c) => /\/api\/(store|loyalty\/me)/.test(c)), calls.join());                              // the page called nothing about consent
  assert.equal((await w.db.query('SELECT count(*) AS n FROM marketing_consents')).rows[0].n, 0);
});
