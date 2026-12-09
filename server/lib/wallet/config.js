'use strict';
// Google Wallet credentials come ONLY from environment variables (Render > Environment). Nothing here is ever logged,
// stored in the database, sent to the browser or committed to GitHub.
//   GOOGLE_WALLET_ISSUER_ID                    the Issuer ID from the Google Pay & Wallet Console (not secret)
//   GOOGLE_WALLET_SERVICE_ACCOUNT_JSON         the whole service-account JSON key file as one value   (SECRET)
//   GOOGLE_WALLET_SERVICE_ACCOUNT_JSON_B64     alternative: the same file encoded in base64            (SECRET)
//   GOOGLE_WALLET_CLASS_SUFFIX                 optional, default "mooncafe_loyalty"
const crypto = require('crypto');

function readServiceAccount(env) {
  let raw = env.GOOGLE_WALLET_SERVICE_ACCOUNT_JSON || '';
  if (!raw && env.GOOGLE_WALLET_SERVICE_ACCOUNT_JSON_B64) {
    try { raw = Buffer.from(env.GOOGLE_WALLET_SERVICE_ACCOUNT_JSON_B64, 'base64').toString('utf8'); } catch (_) { return { problem: 'service_account_not_readable' }; }
  }
  if (!raw.trim()) return { problem: 'missing_service_account' };
  let json;
  try { json = JSON.parse(raw); } catch (_) { return { problem: 'service_account_not_json' }; }
  if (!json || typeof json.client_email !== 'string' || typeof json.private_key !== 'string') return { problem: 'service_account_incomplete' };
  let privateKey;
  try { privateKey = crypto.createPrivateKey(json.private_key.replace(/\\n/g, '\n')); } catch (_) { return { problem: 'service_account_key_invalid' }; }
  return { email: json.client_email, privateKey };
}

// -> { configured, issuerId, classSuffix, email, privateKey, problem }  (privateKey is a KeyObject; never serialise this object)
function loadCredentials(env = process.env) {
  const issuerId = String(env.GOOGLE_WALLET_ISSUER_ID || '').trim();
  const classSuffix = String(env.GOOGLE_WALLET_CLASS_SUFFIX || 'mooncafe_loyalty').trim();
  if (!/^\d{5,25}$/.test(issuerId)) return { configured: false, problem: issuerId ? 'issuer_id_invalid' : 'missing_issuer_id' };
  if (!/^[A-Za-z0-9_-]{3,60}$/.test(classSuffix)) return { configured: false, problem: 'class_suffix_invalid' };
  const sa = readServiceAccount(env);
  if (sa.problem) return { configured: false, issuerId, problem: sa.problem };
  return { configured: true, issuerId, classSuffix, email: sa.email, privateKey: sa.privateKey, classId: `${issuerId}.${classSuffix}` };
}

// what the admin screen may show: facts, never secrets
const publicSummary = (c) => ({ configured: !!c.configured, problem: c.problem || null, issuer_id_set: !!c.issuerId, service_account_email: c.email || null, class_id: c.classId || null });

module.exports = { loadCredentials, publicSummary };
