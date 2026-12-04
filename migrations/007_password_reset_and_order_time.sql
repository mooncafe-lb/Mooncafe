-- 007_password_reset_and_order_time.sql : single-use password reset tokens for the dashboard, the order time stored on its own,
-- and a guard that makes a daily order number impossible to change once it has been given.
-- Additive: one new table, one new nullable column, one trigger. No DROP, no DELETE, no UPDATE of existing rows.
-- Run order: after 006.

-- 1. Password reset tokens. Only a keyed hash of the token is stored (never the token), each token expires and can be used once.
--    Tokens are issued either (a) to an administrator who proves they hold ADMIN_RECOVERY_KEY (a secret only the Render account holder knows)
--    or (b) by a signed-in Super Admin / Manager for an employee (a one-time link). There is no public "send me a reset" endpoint.
CREATE TABLE admin_password_resets (
  id          bigserial PRIMARY KEY,
  admin_id    integer NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  created_by  integer REFERENCES admins(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);
CREATE INDEX admin_password_resets_admin_idx ON admin_password_resets (admin_id);

-- 2. The local (Asia/Beirut) time of the order, stored next to order_date and daily_number. created_at stays the exact UTC instant.
--    Orders created before this migration keep NULL here (their time is still available from created_at).
ALTER TABLE orders ADD COLUMN order_time time;

-- 3. A daily number and its date can never change after creation (not by the application, not by a manual UPDATE by mistake).
CREATE FUNCTION orders_keep_daily_number() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.daily_number IS NOT NULL
     AND (NEW.daily_number IS DISTINCT FROM OLD.daily_number OR NEW.order_date IS DISTINCT FROM OLD.order_date) THEN
    RAISE EXCEPTION 'orders.daily_number and orders.order_date cannot be changed once set';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER orders_keep_daily_number_trg BEFORE UPDATE ON orders
  FOR EACH ROW EXECUTE FUNCTION orders_keep_daily_number();
