'use strict';
// PHASE 1 MUST NEVER REACH WhatsApp, Meta or any network. Three independent proofs: the source, the database, and a full run with every
// network / process primitive of Node replaced by a trap that records and refuses.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { world, dispatch } = require('./helpers/marketing-world');
const { startMarketingWorker } = require('../server/lib/marketing/worker');

const DIR = path.join(__dirname, '..', 'server', 'lib', 'marketing');
const noComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

test('source: the marketing code has no network, process, credential or webhook vocabulary', () => {
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.js')); assert.ok(files.length >= 8);
  const forbidden = [
    [/require\(\s*['"](node:)?(https?|http2|net|tls|dns|dgram|child_process|worker_threads|cluster)['"]\s*\)/, 'a network or process module'],
    [/\bfetch\s*\(/, 'fetch'], [/XMLHttpRequest|WebSocket|EventSource/, 'a browser network API'], [/graph\.facebook|facebook\.com|whatsapp\.com|\bwa\.me\b/i, 'a WhatsApp / Meta address'],
    [/\bAuthorization\b|\bBearer\b|access_token|api[_-]?key|\bsecret\b/i, 'a credential'], [/WHATSAPP_|META_|\bWABA\b|PHONE_NUMBER_ID/, 'a WhatsApp environment variable'],
    [/webhook/i, 'a webhook'], [/process\.env/, 'environment access'],
  ];
  for (const f of files) {
    const code = noComments(fs.readFileSync(path.join(DIR, f), 'utf8'));
    for (const [re, what] of forbidden) assert.ok(!re.test(code), `${f} contains ${what}`);
  }
});

test('source: the marketing routes and pages cannot send, and there is no webhook route anywhere', () => {
  const root = path.join(__dirname, '..');
  const router = fs.readFileSync(path.join(root, 'server/lib/adminRouter.js'), 'utf8');
  const section = router.slice(router.indexOf('// ---- Marketing, PHASE 1'), router.indexOf('// ---- Google Wallet'));
  assert.ok(section.length > 500);
  for (const re of [/fetch\s*\(/, /webhook/i, /send-real|send_real|\/send\b/i, /process\.env/]) assert.ok(!re.test(section), `the marketing routes contain ${re}`);
  const page = path.join(root, 'public/admin/marketing.js');
  if (fs.existsSync(page)) { const code = noComments(fs.readFileSync(page, 'utf8')); assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|graph\.facebook|webhook/i.test(code), 'the marketing page talks to something other than our own dashboard API'); }
});

test('database: there is nowhere to store a real message, a token or a webhook, and "simulated" cannot be false', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', '010_marketing_phase1.sql'), 'utf8').replace(/--[^\n]*/g, '');
  assert.equal((sql.match(/CHECK \(simulated = true\)/g) || []).length, 2);                                        // campaigns and messages
  assert.ok(!/token|secret|api_key|webhook|wa_message_id|access|bearer|password/i.test(sql.replace(/recorded_by/g, '')));
  assert.match(sql, /status\s+text NOT NULL DEFAULT 'queued' CHECK \(status IN \('queued', 'simulated_sent', 'simulated_failed', 'skipped'\)\)/);   // no sent / delivered / read state exists
});

test('runtime: a complete campaign cycle makes ZERO network, DNS, socket or process calls (every primitive is trapped)', async () => {
  const w = await world();
  for (const [i, p] of ['71000001', '71000002', '71000003'].entries()) { await w.order({ phone: p, name: `Customer${i}` }); await w.optIn(p); }
  const calls = []; const restores = [];
  const trap = (obj, names, label) => { for (const n of names) { if (typeof obj[n] !== 'function') continue; const orig = obj[n]; obj[n] = () => { calls.push(`${label}.${n}`); throw new Error(`blocked ${label}.${n}`); }; restores.push(() => { obj[n] = orig; }); } };
  const mods = { http: require('http'), https: require('https'), net: require('net'), tls: require('tls'), dns: require('dns'), child_process: require('child_process'), dgram: require('dgram') };
  trap(mods.http, ['request', 'get'], 'http'); trap(mods.https, ['request', 'get'], 'https'); trap(mods.net, ['connect', 'createConnection'], 'net'); trap(mods.tls, ['connect'], 'tls');
  trap(mods.dns, ['lookup', 'resolve', 'resolve4', 'resolve6', 'resolveAny'], 'dns'); trap(mods.child_process, ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'fork'], 'child_process'); trap(mods.dgram, ['createSocket'], 'dgram');
  const realFetch = globalThis.fetch; globalThis.fetch = () => { calls.push('fetch'); throw new Error('blocked fetch'); }; restores.push(() => { globalThis.fetch = realFetch; });
  try {
    await assert.rejects(async () => globalThis.fetch('https://graph.facebook.com/')); assert.throws(() => mods.https.request('https://example.com')); assert.deepEqual(calls.splice(0), ['fetch', 'https.request']);   // the traps work, then the counter is reset
    const owner = w.owner; const body = { name: 'Winter offer', segment: 'all', body: 'مرحباً {name}! خصم 20% عليك' };         // the whole feature, end to end
    await owner('POST', '/marketing/consents', { phone: '71000009', action: 'opt_in', source: 'whatsapp_message', evidence: 'Customer wrote "اشتراك" on 2026-12-01' });
    await owner('POST', '/marketing/customers/list', {}); await owner('GET', '/marketing/segments');
    const id = (await owner('POST', '/marketing/campaigns', body)).body.id;
    const pre = (await owner('POST', '/marketing/preview', body)).body.audience.eligible_now;
    assert.equal((await owner('POST', `/marketing/campaigns/${id}/confirm`, { expected_recipients: pre })).statusCode, 200);
    const run = await w.svc.campaigns.runDue(); assert.equal(run.simulated_sent, 3);      // the 4th opt-in (71000009) never ordered and has no loyalty account: not a customer, so not in the audience
    const worker = startMarketingWorker({ db: w.db, marketing: w.svc, intervalMs: 1e9 }); await worker.tick(); worker.stop();
    await owner('GET', `/marketing/campaigns/${id}`); await owner('GET', '/marketing/audit'); await owner('GET', '/marketing/consents/verify'); await w.mona('POST', '/marketing/consents', { phone: '71000001', action: 'opt_out' });
    await owner('POST', `/marketing/campaigns/${id}/cancel`);
  } finally { for (const r of restores) r(); }
  assert.deepEqual(calls, [], `network or process calls were attempted: ${calls.join(', ')}`);
});

test('routes: nothing named webhook or send exists on the public or admin side', async () => {
  const w = await world();
  for (const router of [w.adm, w.pub]) assert.deepEqual(router.stack.map((l) => l.path).filter((p) => /webhook|send-real|\/send\b|whatsapp\/send|messages/i.test(p)), []);
  for (const u of ['/webhook', '/marketing/webhook', '/api/webhook', '/webhooks/whatsapp']) assert.equal((await dispatch(w.pub, { method: 'POST', url: u, body: {} })).statusCode, 404);
});
