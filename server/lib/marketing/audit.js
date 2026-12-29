'use strict';
// Audit trail of administrative marketing actions (append-only table). It never contains a full phone number.
const dates = require('../dates');

async function logAudit(client, actor, action, campaignId = null, detail = '') {
  await client.query('INSERT INTO marketing_audit (admin_id, admin_name, action, campaign_id, detail) VALUES ($1,$2,$3,$4,$5)',
    [actor.id, String(actor.name || '').slice(0, 100), action, campaignId, String(detail).slice(0, 300)]);
}

async function listAudit(db, limit = 100) {
  const rows = (await db.query('SELECT id, admin_name, action, campaign_id, detail, created_at FROM marketing_audit ORDER BY id DESC LIMIT $1', [limit])).rows;
  return rows.map((r) => ({ id: r.id, admin_name: r.admin_name, action: r.action, campaign_id: r.campaign_id, detail: r.detail, at: dates.stamp(r.created_at) }));
}
module.exports = { logAudit, listAudit };
