# Moon Cafe / مون كافيه

Ordering website for Moon Cafe (Lebanon): customer site (Arabic first, English), tray with fly-in animation,
checkout that sends a ready WhatsApp message, and an admin dashboard at `/admin`.

Stack: Node 20+, Express, PostgreSQL (Render). No build step. Start: `npm start` (`node server/index.js`).

## Render settings

| Setting | Value |
|---|---|
| Build command | `yarn` (or `npm install`) |
| Start command | `node server/index.js` (or `npm start`) |
| Environment | `DATABASE_URL`, `SESSION_SECRET` (32+ chars), `SETUP_TOKEN`, `NODE_ENV=production`, `MIGRATION_MODE=hold` |

`PORT` is provided by Render. Never commit a real `.env`.

## Database migrations (safe by default)

`MIGRATION_MODE` decides what happens at startup:

* `hold` (default): read-only check, pending migrations are **not** applied. The site still shows the built-in menu.
* `dry-run`: runs pending migrations inside a transaction and **rolls back**; read the result in the Render logs.
  (PostgreSQL sequence counters are not rolled back, so ids may skip numbers later. Harmless.)
* `apply`: applies pending migrations permanently. Use only after a clean dry-run, then set it back to `hold`.

Migrations: `001` base schema, `002` menu structure, `003` menu seed (34 products, Coffee unpriced),
`004` admin sessions, `005` staff accounts, order assignment and activity log, `006` daily order numbers,
private tracking links and customer rating, `007` dashboard password-reset tokens, the order's local time column and a guard that keeps a daily number unchangeable, `008` loyalty program (accounts, points ledger, redemptions), `009` Google Wallet cards (one table), `010` marketing phase 1 (customer-directory view, consent ledger, simulated campaigns). Never edit an applied migration: add a new numbered file.
All of 002-010 are additive (no DROP TABLE/COLUMN, no DELETE). Until 006 is applied the shop keeps working exactly as before
(old order reference, no tracking link); the tracking features switch on by themselves once 006 is applied.

## First run

1. Set `SETUP_TOKEN` in Render, deploy, open `/admin`, create the admin (needs migrations applied).
2. Dashboard: set the opening hours (the cafe is CLOSED until hours or a manual override exist), set Coffee prices
   (products without a price show "Price coming soon" and cannot be ordered), upload product photos.

## Staff, roles and order tracking (dashboard at `/admin`)

| Role | Can do |
|---|---|
| Super Admin | everything: menu, settings, brand, WhatsApp, users (add/edit/disable/delete), orders |
| Manager | all orders (assign, release, update), staff dashboard, add/edit staff accounts. No menu, no site settings, no deleting users, cannot create managers |
| Staff | see orders, receive an order ("استلام الطلب"), update status **only of their own orders**, return their own order to the queue |

* Sign-in is by username or email. Every account has a real full name; that name is written on the order and in the
  log at the moment of each action (it stays readable even if the account is deleted later).
* Order stages: new, received, preparing, ready, out for delivery, delivered/done, cancelled.
* The order page shows "Responsible employee" and the full activity log (created, received by, assigned to,
  every status change with the person and the time). The Staff tab shows, per employee, current orders, orders handled,
  last activity and past orders.
* Permissions are checked on the server on every request (`server/lib/permissions.js`); the browser only hides buttons.
  The last active Super Admin cannot be disabled, demoted or deleted; nobody can disable or delete their own account.

## Loyalty program ("نقاطي")

* Off until a **Super Admin** turns it on in Admin > Loyalty (nothing is given before that). Needs migration 008.
* **Rules (editable):** points per amount (for example 1 point per 100,000 LBP of products; the delivery fee is not counted, fractions are dropped),
  the rewards and their point costs, and whether a customer's phone number must be confirmed before redeeming.
* **Earning:** points are added automatically, in the same database transaction that sets an order to **Delivered/completed**, once per order
  (a unique index refuses a second award, however often the status is updated). Cancelled and unfinished orders never earn.
* **Accounts:** one per customer phone number (created at the first earned points, no sign-up). Every change is a row in `loyalty_transactions`
  (earn, redeem, adjust, refund) and the balance is changed by one atomic statement that can never go below zero.
* **Customers** open **"نقاطي"** (button on the menu page, the order confirmation and the tracking page). They are identified only by the secret
  tracking key of one of their orders (kept in their own browser, or pasted from the tracking link) - never by typing a phone number - and can see only
  their own balance (phone masked), rewards and history. They ask for a reward; the cost always comes from the server settings.
* **Phone confirmation:** because there is no SMS service, a Super Admin or Manager confirms the number (for example after receiving the customer's WhatsApp
  message from that number) with the "Confirm number" button. Until then redemption is blocked (this can be switched off in the rules).
* **Dashboard:** search by phone number, balance and full history, manual add/deduct (a reason is required and the staff member is recorded),
  confirm number, hand over or cancel a pending reward (cancelling returns the points once). Roles: Super Admin everything incl. the rules;
  Manager customers and rewards; Staff nothing.

## WhatsApp webhook (Phase 2: receive only)

`GET/POST /webhooks/whatsapp` receives Meta's verification handshake and signed event notifications (incoming messages, message statuses). It cannot send
anything, is inert until `WHATSAPP_VERIFY_TOKEN` / `WHATSAPP_APP_SECRET` are set, verifies `X-Hub-Signature-256` over the raw bytes, and never logs phone numbers
or message texts. Optional automatic STOP handling (`WHATSAPP_WEBHOOK_AUTO_OPTOUT=true`, needs migration 010). Setup, the exact callback URL and the safety notes
for the current number and the Meta AI Agent: **WHATSAPP_WEBHOOK_SETUP.md**. Code: `server/lib/whatsappWebhook.js`.

## Marketing & customer directory (Phase 1: simulation only)

Admin → Marketing: a read-only customer directory (a database view over orders + loyalty), an append-only consent ledger, segments, and SIMULATED
campaigns. It cannot send anything (no WhatsApp/Meta/network code exists in `server/lib/marketing/`). Needs migration 010. Full description, the manual
consent procedure and the migration steps: **MARKETING_SETUP.md**.

## Google Wallet card (Google only)

One Wallet card per loyalty account: first name (optional), member number, points, next reward, a random QR (never the phone number), Moon Cafe's
location for Nearby Passes, and a **view-only** link back to "نقاطي". Created when the customer taps *Add to Google Wallet*; updated automatically
(background run, retries) on every balance change. Credentials live only in Render environment variables (`GOOGLE_WALLET_ISSUER_ID`,
`GOOGLE_WALLET_SERVICE_ACCOUNT_JSON`). Needs migrations 008 and 009. Full steps, the real-device checklist and troubleshooting: **WALLET_SETUP.md**.
Code: `server/lib/wallet/` (config, google, card, service, worker); dashboard: Loyalty tab > Google Wallet (Super Admin).

## Page code is never cached for long

`server/lib/staticCache.js`: html, js and css are re-checked with the server on every visit (ETag, a tiny 304 answer when unchanged). Before, browsers kept
`app.js` for an hour, so a deployed fix could stay invisible. Open the site with `?debug=tabs` to see which build of the category-tab code is running.
Real-browser tests (Chromium via Playwright): `yarn test:browser` (skipped automatically where Chromium is not installed).

## Forgotten dashboard password (no e-mail needed)

* **Login page > "Forgot password?"**. There is no public "send me a reset" button, so nobody can take over an account from outside.
* **Recovery key:** add the Render variable `ADMIN_RECOVERY_KEY` (a long random text, 32+ characters), redeploy, then open "Forgot password?",
  enter your username/e-mail and the key. The server issues a one-time token (15 minutes), you choose a new password. Wrong key, unknown
  account and disabled account all give the same answer.
* **One-time link for employees:** Staff tab > edit user > "Create a password reset link" (Super Admin for anyone, Manager for staff only).
  The link works once for 30 minutes and looks like `/admin/#/reset/<token>`: the part after `#` is never sent to the server and is removed from the address bar.
* Tokens are stored only as a keyed hash, are single-use, expire, and a reset signs the account out of every browser and clears a lockout.
  Needs migration 007. Roles and permissions are never changed by a reset.

## Order numbers and tracking

* Every order gets a **daily number** (1, 2, 3 ...) that restarts at 1 each day of the **Asia/Beirut** calendar, shown with the
  date and exact time (`Order #12, 21 November 2026, 07:35 AM`; compact `21/11/2026` in the Admin list) on the confirmation, the tracking page, the WhatsApp message and in Admin.
  Date (`order_date`), local time (`order_time`) and number (`daily_number`) are separate columns; the number can never be changed after creation.
* The number comes from a per-day counter row (`order_counters`) incremented by one atomic statement in the same transaction that
  saves the order, never from counting rows. The unique key of an order is its internal id; (order_date, daily_number) is also unique.
* The exact instant is stored in UTC (`created_at`); `order_date` is its Beirut calendar date.
* Each order has a secret 256-bit tracking token. The page `/track/<token>` and `GET /api/track/<token>` accept nothing else, never show
  the customer's name, phone, address or notes, and are rate limited.
* Stages: delivery = Order Received, Confirmed, Preparing, Ready, Out for Delivery, Delivered; pickup = the same without Out for Delivery, ending with
  Picked up (plus Cancelled). The page also has "Need help?" buttons (the cafe's WhatsApp and phone). The page refreshes itself every 10 seconds.
* After Delivered the page shows a thank-you, a 1-5 star rating and (if set in Admin > Content) a Google Maps review link.

## Product images

Images are stored in PostgreSQL (table `images`), not on the server disk, so they survive restarts and deployments. Photos are shrunk in the
browser, converted to WebP (plus a thumbnail) on the server, and the dashboard only says "Saved" after the product has been read back with
its image and the customer menu serves it. If `sharp` cannot load on the server the original file is stored unchanged.
Optional variable `PUBLIC_BASE_URL` (for example `https://your-domain`) fixes the address used in tracking links; by default it is the address the customer used.

## Rules enforced on the server

* Orders are rejected (HTTP 409) while the cafe is closed, WhatsApp ordering is off, or delivery/pickup is off.
* Prices are always recalculated from the database; products without a price cannot be ordered (HTTP 422).
* Admin: scrypt password hashing, hashed session tokens, HttpOnly + SameSite=Strict cookie, lockout after 5 wrong
  passwords, CSRF header check, rate limits on login/setup/orders.

## Tests

`npm test` (Node's built-in runner; `sharp` must be installed). The tests build a SQLite database from the real
migration files and run the real customer and admin code in a fake browser. They do not replace a check on the real
PostgreSQL database (use `MIGRATION_MODE=dry-run`) or a look on a real phone.
