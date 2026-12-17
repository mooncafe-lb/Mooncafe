'use strict';
// Shared by the Wallet tests: a throw-away RSA key (generated here, never a real credential) and a SIMULATED Google Wallet API.
const crypto = require('crypto');
const ISSUER = '3388000000023244414';

// a throw-away service-account key (generated here; never a real credential)
const { privateKey: testPrivatePem, publicKey: testPublicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const SA_EMAIL = 'wallet@moon-cafe-wallet.iam.gserviceaccount.com';
const saJson = JSON.stringify({ type: 'service_account', client_email: SA_EMAIL, private_key: testPrivatePem, project_id: 'moon-cafe-wallet' });
const goodEnv = { GOOGLE_WALLET_ISSUER_ID: ISSUER, GOOGLE_WALLET_SERVICE_ACCOUNT_JSON: saJson };

function fakeGoogle() {
  const g = { calls: [], classes: new Map(), objects: new Map(), mode: {}, onPatch: null };
  g.fetch = async (url, opts = {}) => {
    const u = new URL(url); const method = opts.method || 'GET';
    const isToken = u.hostname === 'oauth2.googleapis.com';
    const body = opts.body && !isToken ? JSON.parse(opts.body) : opts.body;
    g.calls.push({ method, host: u.hostname, path: u.pathname, body, auth: opts.headers && opts.headers.Authorization });
    const out = (status, obj) => ({ ok: status < 400, status, json: async () => obj });
    if (isToken) return g.mode.tokenFail ? out(400, { error: 'invalid_grant' }) : out(200, { access_token: 'test-access-token', expires_in: 3600 });
    if (g.mode.denied) return out(403, { error: { message: 'The caller does not have permission' } });
    if (g.mode.fail && method !== 'GET') return out(g.mode.fail, { error: { message: 'Backend error' } });
    if (method === 'GET' && u.pathname.endsWith('/loyaltyClass') && u.searchParams.has('issuerId')) return out(200, { resources: [...g.classes.values()] });
    const m = u.pathname.match(/\/walletobjects\/v1\/(loyaltyClass|loyaltyObject)(?:\/(.+))?$/);
    const store = m[1] === 'loyaltyClass' ? g.classes : g.objects; const id = m[2] && decodeURIComponent(m[2]);
    if (method === 'GET') return store.has(id) ? out(200, store.get(id)) : out(404, { error: { message: 'Resource not found' } });
    if (method === 'POST') { if (store.has(body.id)) return out(409, { error: { message: 'exists' } }); store.set(body.id, body); return out(200, body); }
    if (method === 'PUT') { store.set(id, body); return out(200, body); }
    if (method === 'PATCH') {
      if (!store.has(id)) return out(404, { error: { message: 'Resource not found' } });
      if (g.onPatch) await g.onPatch(); store.set(id, { ...store.get(id), ...body }); return out(200, store.get(id));
    }
    return out(405, {});
  };
  g.patches = () => g.calls.filter((c) => c.method === 'PATCH' && c.path.includes('loyaltyObject'));
  g.object = () => [...g.objects.values()][0];
  return g;
}


module.exports = { ISSUER, SA_EMAIL, testPrivatePem, testPublicKey, saJson, goodEnv, fakeGoogle };
