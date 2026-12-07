-- 008_loyalty.sql : Moon Cafe loyalty program (points per completed order, rewards, manual adjustments, redemptions).
-- Additive only: three new tables and their indexes. No existing table is changed, no row is touched, nothing is dropped.
-- Run order: after 007. The program stays OFF until a Super Admin turns it on in Admin > Loyalty.

-- One account per customer phone number (E.164, the same format orders already use). It is created automatically the first time
-- the customer earns points, so a customer can collect from the very first order without signing up.
CREATE TABLE loyalty_accounts (
  id                bigserial PRIMARY KEY,
  phone             text NOT NULL UNIQUE,
  name              text NOT NULL DEFAULT '',
  points_balance    integer NOT NULL DEFAULT 0 CHECK (points_balance >= 0),
  lifetime_points   integer NOT NULL DEFAULT 0 CHECK (lifetime_points >= 0),
  phone_verified_at timestamptz,
  verified_by       integer REFERENCES admins(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now()
);

-- The ledger: every change of a balance is one row here (earned, redeemed, adjusted by staff, refunded). The balance in
-- loyalty_accounts can always be checked against the sum of this table.
CREATE TABLE loyalty_transactions (
  id            bigserial PRIMARY KEY,
  account_id    bigint NOT NULL REFERENCES loyalty_accounts(id),
  order_id      bigint REFERENCES orders(id),
  redemption_id bigint,
  type          text NOT NULL CHECK (type IN ('earn', 'redeem', 'adjust', 'refund')),
  points        integer NOT NULL CHECK (points <> 0),
  balance_after integer NOT NULL CHECK (balance_after >= 0),
  reason        text NOT NULL DEFAULT '',
  admin_id      integer REFERENCES admins(id) ON DELETE SET NULL,
  actor_name    text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now()
);
-- The database itself refuses to give points twice for the same order, however many times its status is updated,
-- and refuses a second "redeem" or "refund" row for the same redemption.
CREATE UNIQUE INDEX loyalty_earn_once   ON loyalty_transactions (order_id)      WHERE type = 'earn';
CREATE UNIQUE INDEX loyalty_redeem_once ON loyalty_transactions (redemption_id) WHERE type = 'redeem';
CREATE UNIQUE INDEX loyalty_refund_once ON loyalty_transactions (redemption_id) WHERE type = 'refund';
CREATE INDEX loyalty_transactions_account_idx ON loyalty_transactions (account_id, id);

-- A customer's request to exchange points for a reward. The points are taken immediately; the staff hands the reward over
-- (fulfilled) or cancels the request (the points are returned once).
CREATE TABLE loyalty_redemptions (
  id             bigserial PRIMARY KEY,
  account_id     bigint NOT NULL REFERENCES loyalty_accounts(id),
  reward_id      text NOT NULL,
  reward_name_ar text NOT NULL DEFAULT '',
  reward_name_en text NOT NULL DEFAULT '',
  points_cost    integer NOT NULL CHECK (points_cost > 0),
  code           text NOT NULL UNIQUE,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'fulfilled', 'cancelled')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  handled_at     timestamptz,
  handled_by     integer REFERENCES admins(id) ON DELETE SET NULL,
  handled_name   text NOT NULL DEFAULT ''
);
CREATE INDEX loyalty_redemptions_status_idx ON loyalty_redemptions (status, id);
