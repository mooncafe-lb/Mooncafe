'use strict';
// Keeps the Google cards in step with the balances.
//  - registers a hook so that EVERY balance change marks that customer's card "dirty" inside the same transaction
//  - a background run (every 15 s) tells Google about dirty cards; failures retry later with a growing delay
const loyalty = require('../loyalty');
const { createWallet } = require('./service');

const shared = new WeakMap();
function walletFor(db, config) { if (!shared.has(db)) shared.set(db, createWallet({ db, config })); return shared.get(db); }

function startWalletWorker({ db, config, wallet, intervalMs = 15000 }) {
  const svc = wallet || walletFor(db, config);
  loyalty.setBalanceHook(async (client, accountId) => {
    if ((await svc.schema()).wallet) await client.query('UPDATE wallet_passes SET dirty = true, next_attempt_at = NULL WHERE account_id = $1', [accountId]);
  });
  const tick = async () => {
    try { if ((await svc.available()).ok) await svc.syncDirty(); } catch (e) { console.error('[wallet] background run failed:', String(e.message || e).slice(0, 200)); }
  };
  const timer = setInterval(tick, intervalMs);
  if (timer.unref) timer.unref();
  return { svc, tick, stop() { clearInterval(timer); loyalty.setBalanceHook(null); } };
}

module.exports = { startWalletWorker, walletFor };
