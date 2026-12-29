-- 010_marketing_phase1.sql : Moon Cafe customer directory + marketing consent ledger + SIMULATED campaigns (Phase 1).
-- FOR REVIEW. NOT APPLIED. Run order: after 009.
--
-- PHASE 1 NEVER SENDS ANYTHING. There is no WhatsApp / Meta / Cloud API column, token or webhook anywhere in this file:
-- the campaign and message tables carry CHECK (simulated = true), so even a bug cannot store a "real" message.
-- Additive only: new tables, one view and one index. No existing table or row is touched.

-- 1) Speeds up the per-customer lookups of the directory (read performance only).
CREATE INDEX orders_phone_created_idx ON orders (phone, created_at);

-- 2) Consent ledger. APPEND-ONLY: PostgreSQL triggers below refuse UPDATE, DELETE and TRUNCATE.
--    Every row also carries the hash of the previous row (a chain), so a change made behind the triggers' back is detectable.
--    recorded_by has NO foreign key on purpose: ON DELETE SET NULL would be an UPDATE and the ledger must never change.
CREATE TABLE marketing_consents (
  id                bigserial PRIMARY KEY,
  phone             text NOT NULL CHECK (phone LIKE '+%' AND length(phone) BETWEEN 9 AND 16),
  action            text NOT NULL CHECK (action IN ('opt_in', 'opt_out')),
  source            text NOT NULL CHECK (source IN ('whatsapp_message', 'in_person', 'other')),
  wording_version   text NOT NULL DEFAULT '',
  evidence          text NOT NULL CHECK (length(evidence) >= 10),     -- what the customer actually wrote / said, and when
  recorded_by       integer NOT NULL,
  recorded_by_name  text NOT NULL,
  prev_hash         text NOT NULL UNIQUE,                             -- 'GENESIS' for the first row; UNIQUE also stops two writers forking the chain
  row_hash          text NOT NULL UNIQUE,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX marketing_consents_phone_idx ON marketing_consents (phone, id);

-- 3) Audit trail of administrative actions (same protection).
CREATE TABLE marketing_audit (
  id          bigserial PRIMARY KEY,
  admin_id    integer NOT NULL,
  admin_name  text NOT NULL,
  action      text NOT NULL,
  campaign_id bigint,
  detail      text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- 4) Campaigns (SIMULATED ONLY in Phase 1).
CREATE TABLE marketing_campaigns (
  id                    bigserial PRIMARY KEY,
  name                  text NOT NULL,
  segment               text NOT NULL,
  body                  text NOT NULL,
  simulated             boolean NOT NULL DEFAULT true CHECK (simulated = true),
  status                text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'sending', 'completed', 'cancelled')),
  scheduled_at          timestamptz,
  created_by            integer,
  created_at            timestamptz NOT NULL DEFAULT now(),
  confirmed_by          integer,
  confirmed_at          timestamptz,
  confirmed_recipients  integer,
  started_at            timestamptz,
  finished_at           timestamptz,
  cancelled_by          integer,
  cancelled_at          timestamptz
);

-- 5) One row per recipient per campaign. UNIQUE (campaign_id, phone) = the same customer can never be queued twice for one campaign.
CREATE TABLE marketing_messages (
  id            bigserial PRIMARY KEY,
  campaign_id   bigint NOT NULL REFERENCES marketing_campaigns(id),
  phone         text NOT NULL CHECK (phone LIKE '+%' AND length(phone) BETWEEN 9 AND 16),
  simulated     boolean NOT NULL DEFAULT true CHECK (simulated = true),
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'simulated_sent', 'simulated_failed', 'skipped')),
  skip_reason   text NOT NULL DEFAULT '',
  queued_at     timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz,
  UNIQUE (campaign_id, phone)
);
CREATE INDEX marketing_messages_queue_idx ON marketing_messages (status, campaign_id);

-- 6) The customer directory: a READ-ONLY VIEW over what already exists (orders + loyalty accounts + the consent ledger).
--    No customers table, no copy of any record, nothing to keep in sync. A phone number appears once, even if it has many orders
--    and a loyalty account. Orders and spending count COMPLETED orders only. Loyalty accounts with no order are included.
--    consent_state is the action of the LATEST ledger row for that phone ('opt_in' / 'opt_out'), or 'none' when never recorded.
CREATE VIEW customer_directory AS
SELECT
  k.phone AS phone,
  COALESCE((SELECT x.customer_name FROM orders x WHERE x.phone = k.phone ORDER BY x.created_at DESC, x.id DESC LIMIT 1), a.name, '') AS name,
  (SELECT count(*) FROM orders x WHERE x.phone = k.phone) AS orders_placed,
  (SELECT count(*) FROM orders x WHERE x.phone = k.phone AND x.status = 'completed') AS orders_completed,
  CAST((SELECT COALESCE(SUM(x.total_lbp), 0) FROM orders x WHERE x.phone = k.phone AND x.status = 'completed') AS bigint) AS spend_lbp,
  (SELECT MIN(x.created_at) FROM orders x WHERE x.phone = k.phone AND x.status = 'completed') AS first_order_at,
  (SELECT MAX(x.created_at) FROM orders x WHERE x.phone = k.phone AND x.status = 'completed') AS last_order_at,
  (SELECT x.id FROM orders x WHERE x.phone = k.phone ORDER BY x.created_at DESC, x.id DESC LIMIT 1) AS last_order_id,
  COALESCE(a.points_balance, 0) AS points_balance,
  a.id AS loyalty_account_id,
  COALESCE((SELECT c.action FROM marketing_consents c WHERE c.phone = k.phone ORDER BY c.id DESC LIMIT 1), 'none') AS consent_state
FROM (SELECT phone FROM orders UNION SELECT phone FROM loyalty_accounts) k
LEFT JOIN loyalty_accounts a ON a.phone = k.phone;

-- 7) Append-only protection (PostgreSQL). The application connects as the table owner, so these triggers are what refuse changes;
--    the hash chain exists to reveal a change made by someone who first disabled them.
CREATE FUNCTION marketing_forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP;
END;
$$;
CREATE TRIGGER marketing_consents_no_change BEFORE UPDATE OR DELETE ON marketing_consents
  FOR EACH ROW EXECUTE FUNCTION marketing_forbid_change();
CREATE TRIGGER marketing_consents_no_truncate BEFORE TRUNCATE ON marketing_consents
  FOR EACH STATEMENT EXECUTE FUNCTION marketing_forbid_change();
CREATE TRIGGER marketing_audit_no_change BEFORE UPDATE OR DELETE ON marketing_audit
  FOR EACH ROW EXECUTE FUNCTION marketing_forbid_change();
CREATE TRIGGER marketing_audit_no_truncate BEFORE TRUNCATE ON marketing_audit
  FOR EACH STATEMENT EXECUTE FUNCTION marketing_forbid_change();
REVOKE UPDATE, DELETE, TRUNCATE ON marketing_consents, marketing_audit FROM PUBLIC;
