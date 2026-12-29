# Moon Cafe — Marketing & customer directory, PHASE 1 (simulation only)

**Phase 1 never sends a real message.** There is no WhatsApp / Meta / Cloud API code, no token, no webhook and no network call anywhere in
`server/lib/marketing/` (three automated tests prove it, including a full run with every network primitive trapped). Every campaign result is a
**test result** and is labelled as such. Your current WhatsApp number, the WhatsApp Business app and the Meta AI Agent are not touched.

## What you get

* **Customer directory** — a read-only database VIEW (`customer_directory`) over what already exists: orders + loyalty accounts + the consent ledger.
  No customers table, no second database, no copied records. One profile per phone number (E.164). Orders and spending count **completed** orders only
  (delivery fees included). Loyalty accounts with no order are listed too. Everyone who orders appears automatically — even after a single order.
* **Consent ledger** — append-only. Placing an order is **never** consent. A subscription is recorded only by the **Super Admin**, with the
  customer's own WhatsApp message as evidence (source `whatsapp_message`). Opt-out can be recorded by the Super Admin **and the Manager** and applies at once.
  The database refuses UPDATE / DELETE / TRUNCATE on the ledger and on the audit trail, and a hash chain reveals any change made behind that protection
  (button "Check the ledger").
* **Segments** — all, new, returning, frequent, inactive, loyalty, with valid consent. Thresholds are editable in Marketing → Settings.
  Before anything is scheduled you see three numbers: in the segment / with consent / **eligible now**.
* **Simulated campaigns** — draft → preview (real audience, masked examples) → confirm (the audience is counted again and must equal what you saw) →
  scheduled → simulated run → report. Cancel works for draft, scheduled and running campaigns. Consent is re-checked for **every** message at run time.
  One row per customer per campaign (database-enforced). Sending hours are editable (or switchable off). The minimum gap between two messages to the same
  customer is **off by default** — there is no built-in cap. An optional "test failure %" setting exists only to try the report screen.
* **Permissions** — Super Admin: everything. Manager: sees the directory, segments, campaigns/reports and can record an opt-out. Staff: nothing.
  Full phone numbers appear **only inside a customer's card** (Super Admin and Manager); lists, campaign reports and the audit trail show masked numbers
  (`+961 71 ••• 456`). No phone number is ever put in a URL or written to the logs.
* On "My points" the customer sees an optional note explaining how to subscribe: a plain WhatsApp link that types the word. The page records nothing.

## What Phase 1 deliberately does NOT do

No real sending, no delivery/read statuses (those states do not exist in the database), no webhook, no automatic STOP handling, no self-service sign-up page,
no Google Wallet promotions. Those belong to later phases and need your explicit approval (and a WhatsApp number decision) first.

## How a subscription is recorded (manual, by design)

1. The customer sends the word **"اشتراك"** (or "Subscribe") from their own number to the cafe number (the link on "My points" opens that chat).
2. A Super Admin opens Marketing → Customers → the customer's card (or Marketing → Consent) and records the subscription, pasting the message text and
   time as evidence (at least 10 characters).
3. To stop: the customer sends **"إيقاف"**; the Super Admin or Manager presses "Stop marketing messages now" on the card. It applies immediately.

## Database: migration 010 (review first; nothing is applied by this ZIP)

`migrations/010_marketing_phase1.sql` adds: one index on `orders(phone, created_at)`, four tables (`marketing_consents`, `marketing_audit`,
`marketing_campaigns`, `marketing_messages`), the view `customer_directory`, the append-only triggers and a REVOKE. It changes no existing table and no row.
The site works exactly as before until it is applied (the Marketing tab says "not ready").

Steps (you decide the time; `MIGRATION_MODE` stays `hold` until then):

1. **Pre-flight (read only):** run the queries in `migrations/010_preflight_check.sql.txt` in the Render database shell. Both checks must return 0.
2. Upload this project to GitHub (Render redeploys; nothing changes yet).
3. Render → Environment → `MIGRATION_MODE=dry-run` → redeploy → send me the `[migrate]` log lines (a dry run is rolled back).
4. After we both confirm: `MIGRATION_MODE=apply` → redeploy → then `MIGRATION_MODE=hold` again.
5. Open Admin → Marketing. The banner "TEST MODE: no message was actually sent" is always shown.

## Tests

`node --test --test-concurrency=1 test/*.test.js` (SQLite built from the real migrations) and, with Chromium available,
`node --test test/browser/marketing-admin.browser.test.js` (phone sizes 390 and 360).
