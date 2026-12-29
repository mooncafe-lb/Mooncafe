'use strict';
// Detects whether the database migrations the new site needs have been applied.
// While they are pending the site still works in a read-only "setup" mode with the built-in menu.
const PROBES = {
  menu: [
    'SELECT id, image_id FROM categories LIMIT 1',
    'SELECT id, price_lbp, is_available FROM product_sizes LIMIT 1',
    'SELECT id, selection, is_required, max_choices FROM option_groups LIMIT 1',
    'SELECT id, price_delta_lbp FROM option_choices LIMIT 1',
    'SELECT id, request_id, whatsapp_message, language FROM orders LIMIT 1',
    'SELECT id, size_name_ar, size_name_en, special_instructions FROM order_items LIMIT 1',
    'SELECT id, thumb, sha256, byte_size, original_name FROM images LIMIT 1',
    'SELECT id, order_id, status, changed_by, note FROM order_status_history LIMIT 1',
  ],
  admin: [
    'SELECT id, role, is_active, failed_attempts, locked_until FROM admins LIMIT 1',
    'SELECT id, admin_id, token_hash, expires_at FROM admin_sessions LIMIT 1',
  ],
  marketing: [
    'SELECT id, phone, action, source, evidence, prev_hash, row_hash FROM marketing_consents LIMIT 1',
    'SELECT id, admin_id, action FROM marketing_audit LIMIT 1',
    'SELECT id, segment, simulated, status FROM marketing_campaigns LIMIT 1',
    'SELECT id, campaign_id, phone, simulated, status FROM marketing_messages LIMIT 1',
    'SELECT phone, name, orders_completed, spend_lbp, last_order_id, consent_state FROM customer_directory LIMIT 1',
  ],
  wallet: [
    'SELECT id, account_id, member_code, object_suffix, barcode_value, dirty, next_attempt_at FROM wallet_passes LIMIT 1',
  ],
  loyalty: [
    'SELECT id, phone, points_balance, lifetime_points, phone_verified_at FROM loyalty_accounts LIMIT 1',
    'SELECT id, account_id, order_id, redemption_id, type, points, balance_after FROM loyalty_transactions LIMIT 1',
    'SELECT id, account_id, reward_id, points_cost, code, status FROM loyalty_redemptions LIMIT 1',
  ],
  reset: [
    'SELECT id, admin_id, token_hash, created_by, expires_at, used_at FROM admin_password_resets LIMIT 1',
    'SELECT id, order_time FROM orders LIMIT 1',
  ],
  tracking: [
    'SELECT id, order_date, daily_number, tracking_token, rating, rating_comment, rated_at FROM orders LIMIT 1',
    'SELECT order_date, last_number FROM order_counters LIMIT 1',
  ],
  staff: [
    'SELECT id, username, full_name, last_activity_at, created_by FROM admins LIMIT 1',
    'SELECT id, assigned_to, assigned_name, assigned_at FROM orders LIMIT 1',
    'SELECT id, event, actor_name, target_name FROM order_status_history LIMIT 1',
  ],
};

function createSchemaChecker(db, ttlMs = 15000) {
  let cache = null;
  let at = 0;
  async function probe(list) {
    for (const sql of list) {
      try { await db.query(sql); } catch (_) { return false; }
    }
    return true;
  }
  return async function status(force = false) {
    if (!force && cache && Date.now() - at < ttlMs) return cache;
    cache = { menu: await probe(PROBES.menu), admin: await probe(PROBES.admin), staff: await probe(PROBES.staff), tracking: await probe(PROBES.tracking), reset: await probe(PROBES.reset), loyalty: await probe(PROBES.loyalty), wallet: await probe(PROBES.wallet), marketing: await probe(PROBES.marketing) };
    at = Date.now();
    return cache;
  };
}

module.exports = { createSchemaChecker, PROBES };
