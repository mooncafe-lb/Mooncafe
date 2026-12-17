'use strict';
// Minimal Google Wallet API client with no extra packages: OAuth2 service-account token (JWT bearer), REST calls, and the
// "Add to Google Wallet" link (a JWT signed with the service account's private key).
const crypto = require('crypto');

const API = 'https://walletobjects.googleapis.com/walletobjects/v1';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/wallet_object.issuer';
const b64u = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

class WalletError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

function signJwt(payload, privateKey) {
  const head = b64u({ alg: 'RS256', typ: 'JWT' });
  const body = b64u(payload);
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url');
  return `${head}.${body}.${sig}`;
}

function createGoogleClient({ creds, fetchImpl = globalThis.fetch, now = () => Date.now() }) {
  if (!creds || !creds.configured) throw new WalletError(0, 'not_configured', 'Google Wallet credentials are not configured');
  let token = null; let tokenExpires = 0;

  async function accessToken() {
    if (token && now() < tokenExpires - 60000) return token;
    const iat = Math.floor(now() / 1000);
    const assertion = signJwt({ iss: creds.email, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 }, creds.privateKey);
    const res = await fetchImpl(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString() });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.access_token) throw new WalletError(res.status, 'token_failed', `Google refused the service account (${json.error || res.status})`);
    token = json.access_token; tokenExpires = now() + (Number(json.expires_in) || 3600) * 1000;
    return token;
  }

  async function request(method, path, body) {
    const res = await fetchImpl(`${API}${path}`, { method, headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, body: json };
  }
  const fail = (r, what) => { throw new WalletError(r.status, 'google_error', `${what} failed (${r.status}): ${String((r.body && r.body.error && r.body.error.message) || '').slice(0, 200)}`); };
  const enc = encodeURIComponent;

  return {
    getClass: (id) => request('GET', `/loyaltyClass/${enc(id)}`),
    // read-only: answers 200 only when the service account may use this issuer (403 when it was not invited / wrong role)
    listClasses: (issuerId) => request('GET', `/loyaltyClass?issuerId=${enc(issuerId)}`),
    // the class describes the programme (name, logo, colour, locations): replace it as a whole
    async upsertClass(cls) {
      const cur = await request('GET', `/loyaltyClass/${enc(cls.id)}`);
      if (cur.status === 404) { const r = await request('POST', '/loyaltyClass', cls); if (!r.ok) fail(r, 'Creating the class'); return 'created'; }
      if (!cur.ok) fail(cur, 'Reading the class');
      const r = await request('PUT', `/loyaltyClass/${enc(cls.id)}`, cls); if (!r.ok) fail(r, 'Updating the class'); return 'updated';
    },
    // a customer's card: update the changing parts; create it when Google does not know it yet
    async upsertObject(obj, dynamicFields) {
      const r = await request('PATCH', `/loyaltyObject/${enc(obj.id)}`, dynamicFields);
      if (r.ok) return 'updated';
      if (r.status !== 404) fail(r, 'Updating the card');
      const c = await request('POST', '/loyaltyObject', obj); if (!c.ok) fail(c, 'Creating the card'); return 'created';
    },
    // the link the customer taps. It only names the card (it already exists on Google's side), so it stays short.
    saveUrl(objectId, origin) {
      const jwt = signJwt({ iss: creds.email, aud: 'google', typ: 'savetowallet', iat: Math.floor(now() / 1000), origins: origin ? [origin] : [], payload: { loyaltyObjects: [{ id: objectId }] } }, creds.privateKey);
      return `https://pay.google.com/gp/v/save/${jwt}`;
    },
  };
}

module.exports = { createGoogleClient, signJwt, WalletError, API };
