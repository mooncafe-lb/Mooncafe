'use strict';
// Facade used by the routes and the background worker. PHASE 1: simulated only (no network code exists in this folder).
const { loadAll, save } = require('../settings');
const { createSchemaChecker } = require('../schema');
const consent = require('./consent');
const directory = require('./directory');
const segments = require('./segments');
const campaigns = require('./campaigns');
const audit = require('./audit');
const { logAudit } = require('./audit');
const { maskPhone } = require('./mask');

function createMarketing({ db, schemaChecker, clock = () => new Date() }) {
  const schema = schemaChecker || createSchemaChecker(db);
  const settings = async () => (await loadAll(db)).marketing;
  return {
    schema, maskPhone,
    settings,
    saveSettings: async (input, actor) => {
      await save(db, 'marketing', input);
      await db.withTransaction((c) => logAudit(c, actor, 'settings_changed', null, 'marketing settings'));
      return settings();
    },
    segmentCounts: async () => segments.allCounts(db, await settings(), clock()),
    listCustomers: async (query) => directory.listCustomers(db, query, await settings(), clock()),
    customerCard: (ref) => directory.getCard(db, ref),
    recordConsent: (input, actor) => consent.appendConsent(db, input, actor, clock()),
    verifyConsentChain: async (actor) => { const r = await consent.verifyChain(db); await db.withTransaction((c) => logAudit(c, actor, 'consent_chain_checked', null, r.ok ? `ok, ${r.count} rows` : `BROKEN at ${r.broken_at}`)); return r; },
    campaigns: {
      list: () => campaigns.listCampaigns(db), get: (id, page) => campaigns.report(db, id, { page }),
      create: (input, actor) => campaigns.createCampaign(db, input, actor, clock()), update: (id, input, actor) => campaigns.updateCampaign(db, id, input, actor),
      preview: async (input) => campaigns.preview(db, input, await settings(), clock()),
      confirm: async (id, input, actor) => campaigns.confirmCampaign(db, id, input, actor, await settings(), clock()),
      cancel: (id, actor) => campaigns.cancelCampaign(db, id, actor, clock()),
      runDue: async () => campaigns.runDue(db, await settings(), clock),
    },
    audit: (limit) => audit.listAudit(db, limit),
  };
}
module.exports = { createMarketing };
