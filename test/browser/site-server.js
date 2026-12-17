'use strict';
// A small real HTTP server for browser tests: the real files of public/ plus the real public API (real routers, SQLite test database).
const http = require('http');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const origResolve = Module._resolveFilename;
Module._resolveFilename = function resolve(request, ...rest) {
  return request === 'express' ? path.join(__dirname, '..', 'helpers', 'mock-express.js') : origResolve.call(this, request, ...rest);
};
const { dispatch } = require('../helpers/mock-express');
const { freshDb } = require('../helpers/fixtures');
const { createPublicRouter } = require('../../server/lib/publicRouter');
const { createAdminRouter } = require('../../server/lib/adminRouter');

const PUBLIC = path.join(__dirname, '..', '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };

async function startSite({ port = 0, publicDir = PUBLIC, cache = 'production', wallet, admin } = {}) {
  const { staticOptions } = require('../../server/lib/staticCache');
  const db = await freshDb();
  const walletSvc = typeof wallet === 'function' ? wallet(db) : wallet;
  const pub = createPublicRouter({ db, config: admin ? admin.config : {}, wallet: walletSvc });
  const adm = admin ? createAdminRouter({ db, config: admin.config, wallet: walletSvc }) : null;
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      if (adm && url.pathname.startsWith('/api/admin')) {                       // the real dashboard API, with real cookies
        let body; if (req.method !== 'GET' && req.method !== 'HEAD') { const chunks = []; for await (const c of req) chunks.push(c); const raw = Buffer.concat(chunks).toString('utf8'); try { body = raw ? JSON.parse(raw) : undefined; } catch (_) { body = undefined; } }
        const cookies = Object.fromEntries((req.headers.cookie || '').split(/;\s*/).filter(Boolean).map((c) => { const i = c.indexOf('='); return [c.slice(0, i), decodeURIComponent(c.slice(i + 1))]; }));
        const r = await dispatch(adm, { method: req.method, url: url.pathname.slice('/api/admin'.length) + url.search, headers: { 'x-requested-with': req.headers['x-requested-with'], host: req.headers.host }, cookies, body });
        const headers = { 'Content-Type': 'application/json', ...(r.headers || {}) };
        const setCookie = Object.entries(r.cookiesSet || {}).map(([k, v]) => `${k}=${encodeURIComponent(v.value)}; Path=/; HttpOnly; SameSite=Strict`);
        if (setCookie.length) headers['Set-Cookie'] = setCookie;
        res.writeHead(r.statusCode, headers); return res.end(JSON.stringify(r.body === undefined ? null : r.body));
      }
      if (url.pathname.startsWith('/api/')) {
        let body; if (req.method !== 'GET' && req.method !== 'HEAD') { const chunks = []; for await (const c of req) chunks.push(c); const raw = Buffer.concat(chunks).toString('utf8'); try { body = raw ? JSON.parse(raw) : undefined; } catch (_) { body = undefined; } }
        const r = await dispatch(pub, { method: req.method, url: url.pathname.slice(4) + url.search, headers: {}, body });
        res.writeHead(r.statusCode, { 'Content-Type': 'application/json', ...(r.headers || {}) });
        return res.end(Buffer.isBuffer(r.body) ? r.body : JSON.stringify(r.body));
      }
      const pretty = { '/': 'index.html', '/loyalty': 'loyalty.html', '/admin': 'admin/index.html', '/admin/': 'admin/index.html' };
      let file = path.join(publicDir, pretty[url.pathname] || (url.pathname.startsWith('/track/') ? 'track.html' : url.pathname));
      if (!file.startsWith(publicDir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
      const body = fs.readFileSync(file);
      const etag = `"${require('crypto').createHash('md5').update(body).digest('hex')}"`;
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', ETag: etag };
      if (cache === 'none') headers['Cache-Control'] = 'no-store';
      else if (cache === 'legacy') headers['Cache-Control'] = 'public, max-age=3600';          // what the server sent before: one hour for everything
      else { headers['Cache-Control'] = 'public, max-age=3600'; staticOptions(true).setHeaders({ setHeader: (k, v) => { headers[k] = v; } }, file); }   // the rule in use now
      if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
      res.writeHead(200, headers);
      return res.end(body);
    } catch (e) { res.writeHead(500); res.end(String(e.stack || e)); }
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, db, close: () => new Promise((r) => server.close(r)) };
}
module.exports = { startSite, PUBLIC };
