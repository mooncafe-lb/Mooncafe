-- 009_google_wallet.sql : Google Wallet loyalty cards for Moon Cafe (one card per loyalty account).
-- FOR REVIEW. NOT APPLIED. Run order: after 008 (it references loyalty_accounts).
-- Additive only: one new table and one index. No existing table or row is touched, nothing is dropped.
-- Nothing secret is stored here: the Google credentials live only in Render environment variables.

CREATE TABLE wallet_passes (
  id                  bigserial PRIMARY KEY,
  account_id          bigint NOT NULL UNIQUE REFERENCES loyalty_accounts(id),
  member_code         text   NOT NULL UNIQUE,   -- shown on the card, e.g. MC-000042 (the phone number is never shown)
  object_suffix       text   NOT NULL UNIQUE,   -- random part of the Google object id; also the base of the view-only card key
  barcode_value       text   NOT NULL UNIQUE,   -- content of the QR code: random, unique, reveals nothing about the customer
  created_at          timestamptz NOT NULL DEFAULT now(),
  object_created_at   timestamptz,              -- when Google confirmed that the card exists
  dirty               boolean NOT NULL DEFAULT true,   -- the balance changed and Google still has to be told
  last_synced_at      timestamptz,
  last_synced_balance integer,
  error_count         integer NOT NULL DEFAULT 0,
  last_error          text NOT NULL DEFAULT '',
  next_attempt_at     timestamptz               -- retry later (growing delay) after a Google error
);
CREATE INDEX wallet_passes_dirty_idx ON wallet_passes (dirty, next_attempt_at);
