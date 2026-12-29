'use strict';
// Background run for SIMULATED campaigns (every 20 s). It only moves database rows; it has no way to contact anything outside the server.
const { createMarketing } = require('./index');

const shared = new WeakMap();
function marketingFor(db) { if (!shared.has(db)) shared.set(db, createMarketing({ db })); return shared.get(db); }

function startMarketingWorker({ db, marketing, intervalMs = 20000 }) {
  const svc = marketing || marketingFor(db);
  let running = false;
  const tick = async () => {
    if (running) return null;
    running = true;
    try { if ((await svc.schema()).marketing) return await svc.campaigns.runDue(); } catch (e) { console.error('[marketing] simulated run failed:', String(e.message || e).slice(0, 200)); } finally { running = false; }
    return null;
  };
  const timer = setInterval(tick, intervalMs);
  if (timer.unref) timer.unref();
  return { tick, stop() { clearInterval(timer); } };
}
module.exports = { startMarketingWorker, marketingFor };
