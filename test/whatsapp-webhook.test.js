'use strict';
// PHASE 2 (receive only): the WhatsApp Cloud API webhook. Verification handshake, signature check over the raw bytes, safe event handling.
// Nothing here can send a message, and nothing contacts the network.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { world, dispatch } = require('./helpers/marketing-world');
const { createWhatsAppWebhookRouter, verifySignature, stopKeyword, readRaw, MAX_BODY_BYTES } = require('../server/lib/whatsappWebhook');

const SECRET = 'meta-app-secret-for-tests-0123456789abcdef';
const TOKEN = 'my-own-verify-token-for-tests';
const ENV = { WHATSAPP_VERIFY_TOKEN: TOKEN, WHATSAPP_APP_SECRET: SECRET };
const sign = (raw, secret = SECRET) => `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`;
const NOW = new Date('2026-12-10T10:00:00Z');

function make({ env = ENV, db, schemaChecker, limits } = {}) {
  const logs = []; const logger = { log: (...a) => logs.push(a.join(' ')), warn: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')) };
  const router = createWhatsAppWebhookRouter({ db, env, now: () => NOW, logger, schemaChecker, limits });
  const get = (qs) => dispatch(router, { method: 'GET', url: `/${qs}` });
  const post = (payload, { header, secret = SECRET, raw } = {}) => {
    const rawBody = raw !== undefined ? raw : Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload));
    return dispatch(router, { method: 'POST', url: '/', rawBody, headers: { 'x-hub-signature-256': header === undefined ? sign(rawBody, secret) : header, 'content-type': 'application/json' } });
  };
  return { router, logs, get, post };
}
const value = (extra) => ({ object: 'whatsapp_business_account', entry: [{ id: '1234567890', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '15550001111', phone_number_id: '109876543210' }, ...extra } }] }] });
const textMsg = (id, from, body) => ({ from, id, timestamp: '1766000000', type: 'text', text: { body } });
const logText = (c) => c.logs.join('\n');

// ------------------------------------------------------------------------------------------------ verification (GET)
test('GET verification: the right token returns the challenge as plain text; everything else is refused', async () => {
  const c = make();
  const ok = await c.get(`?hub.mode=subscribe&hub.verify_token=${TOKEN}&hub.challenge=1158201444`);
  assert.deepEqual([ok.statusCode, ok.body, ok.headers['Content-Type']], [200, '1158201444', 'text/plain; charset=utf-8']);
  assert.equal((await c.get(`?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1158201444`)).statusCode, 403);
  assert.equal((await c.get(`?hub.mode=subscribe&hub.verify_token=${TOKEN.slice(0, -1)}&hub.challenge=1`)).statusCode, 403);          // a prefix of the token is not the token
  assert.equal((await c.get(`?hub.mode=subscribe&hub.verify_token=${TOKEN}x&hub.challenge=1`)).statusCode, 403);
  assert.equal((await c.get(`?hub.mode=unsubscribe&hub.verify_token=${TOKEN}&hub.challenge=1`)).statusCode, 403);
  assert.equal((await c.get(`?hub.verify_token=${TOKEN}&hub.challenge=1`)).statusCode, 403);
  assert.equal((await c.get('')).statusCode, 403);
  assert.equal((await c.get(`?hub.mode=subscribe&hub.verify_token=${TOKEN}`)).statusCode, 400);                                          // no challenge
  for (const bad of ['<script>alert(1)</script>', 'a'.repeat(200), 'x%20y']) assert.equal((await c.get(`?hub.mode=subscribe&hub.verify_token=${TOKEN}&hub.challenge=${bad}`)).statusCode, 400, bad);   // nothing odd is ever echoed back
  // Express can also deliver the dotted names as a nested object
  const nested = await dispatch(c.router, { method: 'GET', url: '/' }); assert.equal(nested.statusCode, 403);
  assert.equal((await make({ env: {} }).get(`?hub.mode=subscribe&hub.verify_token=&hub.challenge=1`)).statusCode, 503);                 // not configured: refuses, even an empty token
});

test('without the environment variables the endpoint is inert: nothing is accepted, nothing is processed', async () => {
  const c = make({ env: {} });
  assert.equal((await c.get(`?hub.mode=subscribe&hub.verify_token=${TOKEN}&hub.challenge=1`)).statusCode, 503);
  const r = await c.post(value({ messages: [textMsg('wamid.A', '96171000001', 'hello')] }), { header: sign(Buffer.from('x'), 'anything') });
  assert.equal(r.statusCode, 503); assert.ok(!/event received/.test(logText(c)));
  const onlyToken = make({ env: { WHATSAPP_VERIFY_TOKEN: TOKEN } });                                                                       // a verify token alone never allows unsigned events
  assert.equal((await onlyToken.post(value({}))).statusCode, 503);
});

// ------------------------------------------------------------------------------------------------ signatures (POST)
test('POST signature: only the exact HMAC-SHA256 of the raw bytes with the app secret is accepted', async () => {
  const c = make(); const payload = value({ statuses: [{ id: 'wamid.S1', status: 'delivered', timestamp: '1766000001', recipient_id: '96171000001' }] });
  const raw = Buffer.from(JSON.stringify(payload));
  assert.equal((await c.post(payload)).statusCode, 200);
  assert.equal((await c.post(payload, { header: sign(raw).toUpperCase().replace('SHA256=', 'sha256=') })).statusCode, 200);                // upper-case hex is the same signature
  for (const [name, opts] of [
    ['no header', { header: null }], ['empty header', { header: '' }], ['wrong secret', { secret: 'another-secret' }], ['sha1 prefix', { header: sign(raw).replace('sha256=', 'sha1=') }],
    ['no prefix', { header: sign(raw).slice(7) }], ['too short', { header: sign(raw).slice(0, -2) }], ['too long', { header: `${sign(raw)}00` }], ['not hex', { header: `sha256=${'z'.repeat(64)}` }],
    ['whitespace', { header: ` ${sign(raw)}` }], ['array-like', { header: 'sha256=' }],
  ]) {
    const r = await c.post(payload, opts); assert.equal(r.statusCode, 401, name); assert.deepEqual(r.body, { error: 'invalid_signature' });
  }
  // the signature covers the exact bytes: the same JSON with other whitespace, or one changed byte, is refused
  const pretty = Buffer.from(JSON.stringify(payload, null, 2)); assert.equal((await c.post(null, { raw: pretty, header: sign(raw) })).statusCode, 401);
  const tampered = Buffer.from(raw); tampered[tampered.length - 5] ^= 1; assert.equal((await c.post(null, { raw: tampered, header: sign(raw) })).statusCode, 401);
  assert.equal((await c.post(null, { raw: Buffer.alloc(0), header: sign(Buffer.alloc(0)) })).statusCode, 400);                              // validly signed but empty: not JSON
  assert.equal((await c.post(null, { raw: Buffer.from('{"object": '), header: sign(Buffer.from('{"object": ')) })).statusCode, 400);         // validly signed but broken JSON
  assert.equal(verifySignature(raw, sign(raw), SECRET), true); assert.equal(verifySignature(raw, sign(raw), ''), false); assert.equal(verifySignature('text', sign(raw), SECRET), false);
});

test('an invalid signature is refused BEFORE anything is read or acted on, and the log never repeats what was sent', async () => {
  const w = await world(); await w.order({ phone: '71000001' }); await w.optIn('71000001');
  const c = make({ env: { ...ENV, WHATSAPP_WEBHOOK_AUTO_OPTOUT: 'true' }, db: w.db });
  const payload = value({ messages: [textMsg('wamid.EVIL', '96171000001', 'STOP')] });
  for (let i = 0; i < 5; i++) assert.equal((await c.post(payload, { secret: 'attacker' })).statusCode, 401);
  assert.equal((await w.svc.segmentCounts()).find((s) => s.segment === 'opted_in').consented, 1);                                         // the forged STOP changed nothing
  assert.ok(!/event received/.test(logText(c))); assert.ok(!/96171000001|STOP|wamid/.test(logText(c)));
  assert.equal(logText(c).split('\n').filter((l) => /refused: missing or invalid signature/.test(l)).length, 1);                           // one summary line, not one per request
});

// ------------------------------------------------------------------------------------------------ events
test('incoming messages and status updates are handled, counted and logged without personal data', async () => {
  const c = make();
  const payload = value({
    contacts: [{ profile: { name: 'Sara Haddad' }, wa_id: '96171123456' }],
    messages: [textMsg('wamid.M1', '96171123456', 'Hello, is the cafe open? 0771234567'), { from: '96171123456', id: 'wamid.M2', timestamp: '1766000002', type: 'image', image: { id: 'MEDIA1', mime_type: 'image/jpeg' } }],
    statuses: [{ id: 'wamid.S1', status: 'sent', timestamp: '1766000003', recipient_id: '96171123456' }, { id: 'wamid.S1', status: 'delivered', timestamp: '1766000004', recipient_id: '96171123456' },
      { id: 'wamid.S2', status: 'failed', timestamp: '1766000005', recipient_id: '96171123456', errors: [{ code: 131049, title: 'Maintain healthy ecosystem engagement' }] }],
  });
  const r = await c.post(payload); assert.deepEqual([r.statusCode, r.body], [200, 'OK']);
  assert.match(logText(c), /event received: messages=2 statuses=sent:1,delivered:1,failed:1 failed_codes=131049 stop_words=0 opt_outs_recorded=0 duplicates=0 ignored=0/);
  for (const secret of ['96171123456', 'Sara', 'Haddad', 'Hello', 'open?', '0771234567', 'wamid', 'MEDIA1', SECRET, TOKEN, 'sha256=']) assert.ok(!logText(c).includes(secret), `logged: ${secret}`);
  const again = await c.post(payload); assert.equal(again.statusCode, 200);                                                                // Meta retries: each event is counted once
  assert.match(logText(c).split('\n').pop(), /messages=2 statuses=- stop_words=0 opt_outs_recorded=0 duplicates=5 ignored=0/);          // 2 messages + 3 statuses, all already seen
});

test('unknown, broken and hostile payload shapes are acknowledged (200) and ignored, never crash', async () => {
  const c = make();
  const shapes = [{}, [], '"text"', 'null', '123', { object: 'page', entry: [] }, { object: 'whatsapp_business_account' }, { object: 'whatsapp_business_account', entry: 'x' }, { object: 'whatsapp_business_account', entry: [null, 5, 'x', {}, { changes: 'no' }, { changes: [null, { field: 'messages' }, { field: 'messages', value: 'no' }] }] },
    value({ messages: 'not an array', statuses: { not: 'array' } }), value({ messages: [null, 7, {}, { id: 5, from: 'abc' }, { id: 'wamid.X', from: 'not digits' }, { id: 'a'.repeat(500), from: '96171000001' }] }),
    value({ statuses: [null, { id: 'wamid.X', status: 'exploded' }, { id: 'wamid.Y' }] }), { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'standby', value: { messages: [textMsg('wamid.Z', '96171000001', 'x')] } }, { field: 'smb_message_echoes', value: {} }] }] }];
  for (const [i, s] of shapes.entries()) assert.equal((await c.post(s)).statusCode, 200, `shape ${i}`);
  assert.ok(!/error|failed:/i.test(logText(c).replace(/failed_codes/g, '')));
  const huge = { object: 'whatsapp_business_account', entry: Array.from({ length: 1000 }, () => ({ changes: [] })) }; assert.equal((await c.post(huge)).statusCode, 200);       // bounded work
});

test('size limit, methods and rate limit', async () => {
  const c = make({ limits: { get: 2, post: 3 } });
  const big = Buffer.alloc(MAX_BODY_BYTES + 1, 97); assert.equal((await c.post(null, { raw: big, header: sign(big) })).statusCode, 413);
  assert.equal((await dispatch(c.router, { method: 'PUT', url: '/' })).statusCode, 405); assert.equal((await dispatch(c.router, { method: 'DELETE', url: '/' })).statusCode, 405);
  assert.equal((await dispatch(c.router, { method: 'PUT', url: '/' })).headers.Allow, 'GET, POST');
  const g = make({ limits: { get: 2 } }); const q = `?hub.mode=subscribe&hub.verify_token=${TOKEN}&hub.challenge=7`;
  assert.deepEqual([(await g.get(q)).statusCode, (await g.get(q)).statusCode, (await g.get(q)).statusCode], [200, 200, 429]);
});

test('the raw body is read from a real HTTP request stream, with the size limit enforced', async () => {
  const server = http.createServer(async (req, res) => {
    try { const raw = await readRaw(req, 1024); res.writeHead(200); res.end(JSON.stringify({ length: raw.length, valid: verifySignature(raw, req.headers['x-hub-signature-256'], SECRET) })); }
    catch (e) { res.writeHead(e.status || 400); res.end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); const port = server.address().port;
  const send = (body, headers = {}) => new Promise((resolve, reject) => { const rq = http.request({ host: '127.0.0.1', port, method: 'POST', headers: { 'content-type': 'application/json', ...headers } }, (res) => { let d = ''; res.on('data', (x) => { d += x; }); res.on('end', () => resolve({ status: res.statusCode, body: d })); }); rq.on('error', (e) => resolve({ status: e.code })); rq.end(body); });
  try {
    const body = Buffer.from(JSON.stringify(value({ messages: [textMsg('wamid.R', '96171000001', 'héllo — مرحبا')] })));
    assert.deepEqual(JSON.parse((await send(body, { 'x-hub-signature-256': sign(body) })).body), { length: body.length, valid: true });      // multi-byte text: bytes, not characters
    assert.equal(JSON.parse((await send(body, { 'x-hub-signature-256': sign(Buffer.from('other')) })).body).valid, false);
    const r = await send(Buffer.alloc(5000, 97)); assert.ok([413, 'ECONNRESET', 'EPIPE'].includes(r.status), String(r.status));
  } finally { server.close(); }
});

// ------------------------------------------------------------------------------------------------ STOP handling (off by default)
test('STOP words are recognised exactly (Arabic and English variants), never inside a longer sentence', () => {
  for (const ok of ['STOP', 'stop', ' Stop! ', 'Unsubscribe', 'إيقاف', 'ايقاف', 'إيقاف.', 'إيقــاف', 'الغاء الاشتراك', 'إلغاء الاشتراك', 'ايقاف الرسائل', 'Stop promotions']) assert.ok(stopKeyword({ text: { body: ok } }), ok);
  for (const no of ['please stop by at five', 'don\'t stop', 'stopping', 'إلغاء', 'الغاء الطلب', 'ايقاف الطلب رقم 5', 'thanks', '', 'a'.repeat(300)]) assert.equal(stopKeyword({ text: { body: no } }), null, no);
  assert.ok(stopKeyword({ type: 'button', button: { text: 'Stop promotions', payload: 'x' } })); assert.ok(stopKeyword({ interactive: { button_reply: { title: 'إيقاف' } } }));
  assert.equal(stopKeyword({ text: { body: 5 } }), null); assert.equal(stopKeyword(null), null);
});

test('automatic opt-out (OFF unless WHATSAPP_WEBHOOK_AUTO_OPTOUT is set): a signed STOP records an opt-out in the consent ledger, once', async () => {
  const w = await world(); for (const p of ['71000001', '71000002']) { await w.order({ phone: p }); await w.optIn(p); }
  const stop = (id, from, body = 'STOP') => value({ messages: [textMsg(id, from, body)] });
  const off = make({ db: w.db }); assert.equal((await off.post(stop('wamid.1', '96171000001'))).statusCode, 200);
  assert.equal((await w.svc.segmentCounts()).find((s) => s.segment === 'opted_in').consented, 2);                                         // flag off: recognised and counted, nothing recorded
  assert.match(logText(off), /stop_words=1 opt_outs_recorded=0/);
  const on = make({ env: { ...ENV, WHATSAPP_WEBHOOK_AUTO_OPTOUT: 'true' }, db: w.db });
  assert.equal((await on.post(stop('wamid.2', '96171000001', ' إيقاف '))).statusCode, 200);
  assert.equal((await w.svc.segmentCounts()).find((s) => s.segment === 'opted_in').consented, 1);                                         // effective at once
  assert.match(logText(on), /stop_words=1 opt_outs_recorded=1/);
  const row = (await w.db.query("SELECT * FROM marketing_consents WHERE phone = '+96171000001' ORDER BY id DESC LIMIT 1")).rows[0];
  assert.deepEqual([row.action, row.source, row.recorded_by, row.recorded_by_name], ['opt_out', 'whatsapp_message', 0, 'whatsapp-webhook']);
  assert.match(row.evidence, /^Customer sent the STOP word "ايقاف" on WhatsApp \(message wamid\.2|^Customer sent the STOP word "ايقاف" on WhatsApp \(message amid\.2\)/); assert.ok(!row.evidence.includes('96171000001'));   // no phone in the evidence text
  assert.deepEqual(await w.svc.verifyConsentChain({ id: 1, name: 'x', role: 'super_admin' }), { ok: true, count: (await w.db.query('SELECT count(*) AS n FROM marketing_consents')).rows[0].n });
  assert.equal((await on.post(stop('wamid.2', '96171000001', 'STOP'))).statusCode, 200);                                                  // Meta's retry of the same message: counted as a duplicate
  assert.match(logText(on).split('\n').pop(), /duplicates=1/);
  assert.equal((await on.post(stop('wamid.3', '96171000001'))).statusCode, 200);                                                          // the same customer again: already unsubscribed, nothing more recorded
  assert.equal((await w.db.query("SELECT count(*) AS n FROM marketing_consents WHERE phone = '+96171000001' AND action = 'opt_out'")).rows[0].n, 1);
  assert.equal((await on.post(stop('wamid.4', '96171000002', 'please stop by at five'))).statusCode, 200);                                // an ordinary sentence never unsubscribes
  assert.equal((await w.svc.segmentCounts()).find((s) => s.segment === 'opted_in').consented, 1);
  assert.ok(!/96171000001|96171000002|wamid|STOP"|إيقاف/.test(logText(on)), 'personal data or message text was logged');
  // a customer can still subscribe again later (a new, evidenced opt-in): the webhook never blocks that
  assert.equal((await w.owner('POST', '/marketing/consents', { phone: '71000001', action: 'opt_in', source: 'whatsapp_message', evidence: 'Customer wrote "اشتراك" again on 2026-12-12' })).statusCode, 201);
});

test('automatic opt-out: a database failure answers 500 so Meta retries (and is not remembered as done); before migration 010 it is skipped', async () => {
  const w = await world(); await w.order({ phone: '71000001' }); await w.optIn('71000001');
  const flaky = { query: w.db.query.bind(w.db), withTransaction: async () => { throw new Error('connection lost'); } };
  const msg = value({ messages: [textMsg('wamid.RETRY', '96171000001', 'STOP')] });
  const bad = make({ env: { ...ENV, WHATSAPP_WEBHOOK_AUTO_OPTOUT: '1' }, db: flaky, schemaChecker: async () => ({ marketing: true }) });
  assert.equal((await bad.post(msg)).statusCode, 500); assert.match(logText(bad), /processing failed \(Meta will retry\): connection lost/);
  assert.equal((await w.svc.segmentCounts()).find((s) => s.segment === 'opted_in').consented, 1);
  const good = make({ env: { ...ENV, WHATSAPP_WEBHOOK_AUTO_OPTOUT: '1' }, db: w.db });
  const r1 = await good.post(msg); assert.equal(r1.statusCode, 200); assert.equal((await w.svc.segmentCounts()).find((s) => s.segment === 'opted_in').consented, 0);
  const legacy = make({ env: { ...ENV, WHATSAPP_WEBHOOK_AUTO_OPTOUT: '1' }, db: w.db, schemaChecker: async () => ({ marketing: false }) });
  assert.equal((await legacy.post(value({ messages: [textMsg('wamid.L', '96171000001', 'STOP')] }))).statusCode, 200); assert.match(logText(legacy), /marketing tables are not ready \(migration 010\)/);
});

// ------------------------------------------------------------------------------------------------ it cannot send, and it is mounted correctly
test('RECEIVE ONLY: the webhook module has no outbound capability, and processing events makes zero network or process calls', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server/lib/whatsappWebhook.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  for (const [re, what] of [[/require\(\s*['"](node:)?(https?|http2|net|tls|dns|dgram|child_process)['"]\s*\)/, 'a network module'], [/\bfetch\s*\(/, 'fetch'], [/graph\.facebook|facebook\.com|wa\.me/i, 'a Meta address'], [/\bBearer\b|access_token|ACCESS_TOKEN|Authorization/, 'an access token'], [/\/messages\b|messaging_product\s*:|sendMessage|send_message|PHONE_NUMBER_ID|WABA/, 'a send call']]) assert.ok(!re.test(src), `whatsappWebhook.js contains ${what}`);
  const w = await world(); await w.order({ phone: '71000001' }); await w.optIn('71000001');
  const c = make({ env: { ...ENV, WHATSAPP_WEBHOOK_AUTO_OPTOUT: 'true' }, db: w.db });
  const calls = []; const restores = [];
  const trap = (obj, names, label) => { for (const n of names) { if (typeof obj[n] !== 'function') continue; const o = obj[n]; obj[n] = () => { calls.push(`${label}.${n}`); throw new Error('blocked'); }; restores.push(() => { obj[n] = o; }); } };
  trap(require('http'), ['request', 'get'], 'http'); trap(require('https'), ['request', 'get'], 'https'); trap(require('net'), ['connect', 'createConnection'], 'net'); trap(require('tls'), ['connect'], 'tls');
  trap(require('dns'), ['lookup', 'resolve', 'resolve4', 'resolve6'], 'dns'); trap(require('child_process'), ['spawn', 'exec', 'execFile', 'fork', 'spawnSync', 'execSync'], 'child_process');
  const f = globalThis.fetch; globalThis.fetch = () => { calls.push('fetch'); throw new Error('blocked'); }; restores.push(() => { globalThis.fetch = f; });
  try {
    for (let i = 0; i < 3; i++) await c.post(value({ messages: [textMsg(`wamid.N${i}`, '96171000001', i === 2 ? 'STOP' : 'hello')], statuses: [{ id: `wamid.T${i}`, status: 'read', timestamp: '1' }] }));
    await c.get(`?hub.mode=subscribe&hub.verify_token=${TOKEN}&hub.challenge=5`);
  } finally { for (const r of restores) r(); }
  assert.deepEqual(calls, []);
});

test('server/index.js mounts the webhook at /webhooks/whatsapp BEFORE express.json() (the signature needs the raw bytes)', () => {
  const index = fs.readFileSync(path.join(__dirname, '..', 'server/index.js'), 'utf8');
  const mount = index.indexOf("app.use('/webhooks/whatsapp'"); const json = index.indexOf('app.use(express.json');
  assert.ok(mount > 0 && json > 0 && mount < json, 'the webhook must be mounted before express.json()');
  assert.ok(index.includes("require('./lib/whatsappWebhook').createWhatsAppWebhookRouter({ db })"));
  assert.equal(require('../server/lib/whatsappWebhook').WEBHOOK_PATH, '/webhooks/whatsapp');
  assert.ok(!/body-parser|express\.raw|bodyParser/.test(fs.readFileSync(path.join(__dirname, '..', 'server/lib/whatsappWebhook.js'), 'utf8').replace(/\/\/.*$/gm, '')));
});
