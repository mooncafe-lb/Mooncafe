# Google Wallet for Moon Cafe — setup (Google Wallet only)

Moon Cafe Rewards / نقاط مون كافيه: each loyalty account can have **one Google Wallet card** showing the first name (optional) and a member
number, the points, the next reward and a private QR code. The card is updated automatically whenever points change.
**No secret is stored in GitHub, in the database or in the browser. The phone number is never on the card.**

## 0. What the code does and does not do

* The card is created when a customer taps **Add to Google Wallet** on "نقاطي" (or on the tracking page after delivery). Only the owner of an order
  (secret tracking key) can get the link.
* Every change of points (order delivered, manual add/deduct, reward redeemed or cancelled) marks the card "out of date"; a background run (every ~15 s)
  tells Google. If Google is unreachable the update is retried later (30 s, 1 min, 2 min … up to 1 h). Orders and points never wait for Google.
* The card contains a **view-only** link to "نقاطي": it shows the points but can never redeem.
* **Nearby Passes:** the class carries Moon Cafe's location (33.622093, 35.410256). Google decides when and where a reminder appears; it only works for
  customers who enabled notifications and precise location for Wallet, and they can switch it off on the card. We send no messages of our own.
* Google Wallet only. There is no Apple Wallet code.

## 1. What you already did (Google side)

* Issuer ID: `3388000000023244414` (Google Pay & Wallet Console).
* Google Cloud project "Moon Cafe Wallet" with the Google Wallet API enabled.
* A service account with a JSON key, invited as **Developer** in the Pay & Wallet Console (Users).

## 2. Render environment variables (you set them; I never touch Render)

Render → your service → **Environment**:

| Name | Value | Secret? |
|---|---|---|
| `GOOGLE_WALLET_ISSUER_ID` | `3388000000023244414` | no |
| `GOOGLE_WALLET_SERVICE_ACCOUNT_JSON` | the **whole content** of the downloaded JSON key file, pasted as one value | **YES** |
| `GOOGLE_WALLET_SERVICE_ACCOUNT_JSON_B64` | *(only if pasting the JSON gives trouble)* the same file in base64, instead of the line above | **YES** |
| `GOOGLE_WALLET_CLASS_SUFFIX` | optional, default `mooncafe_loyalty` | no |
| `PUBLIC_BASE_URL` | optional. If empty, the site address in the dashboard is used (`https://mooncafe-mdce.onrender.com`) | no |

Rules: never put the JSON file in GitHub, in a chat or in an e-mail. If it was exposed anywhere, delete that key in Google Cloud (IAM → Service accounts → Keys)
and create a new one. The key is read only by the server; no page, API answer or log ever contains it.
Do not change `MIGRATION_MODE` for this step.

## 3. Database: migration 009 (review first, then apply with your approval)

`migrations/009_google_wallet.sql` adds **one table** (`wallet_passes`) and one index. It does not touch existing tables or rows and holds no secrets.
It needs migration 008 (loyalty) to be applied first.

1. Upload the project to GitHub and let Render deploy (nothing changes for customers: the button stays hidden).
2. `MIGRATION_MODE=dry-run` → deploy → send me the `[migrate]` lines (nothing is saved in this mode).
3. After we both confirm: `MIGRATION_MODE=apply` → deploy → then `MIGRATION_MODE=hold` again.

## 4. Switch it on (Admin → Loyalty → Google Wallet box, Super Admin only)

1. Open the box: the status list must show *database ready*, *credentials set in Render* and the service-account e-mail.
2. **Check connection**: "Connection works ✓" is expected. If it says Google refused access, the service account is not yet a Developer user in the Console.
3. **Sync card design** (creates the class at Google: name, logo, colour, location).
4. Tick **Turn on the Google Wallet card**, check the names / colour `#FFC000` / coordinates / Nearby switch, **Save**.
5. The status line "Customers can see the Google Wallet button now ✓" confirms everything is in place. (The loyalty programme must also be on.)

## 5. The official button picture

Google requires its own "Add to Google Wallet" button artwork (Google Wallet brand guidelines). Download it and save it **exactly** as
`public/assets/wallet/add-to-google-wallet.svg` (commit it to GitHub). Until that file exists the site shows a plain text button, so everything still works.

## 6. Real-device test checklist (this is NOT done by the automatic tests — you must do it)

While the Wallet account is in **Demo mode**, only people with a role in the Pay & Wallet Console (or added as test accounts) can add the card, and it is marked as a test.

- [ ] Place a test order with your own phone number, mark it **Delivered** in the dashboard → points appear in "نقاطي".
- [ ] On an Android phone signed in with a test/Developer Google account: open "نقاطي" → **Add to Google Wallet** → the card opens → **Save**.
- [ ] The card shows: Moon Cafe Rewards, your first name, member number `MC-…`, the points, "next reward", a QR code. **No phone number anywhere.**
- [ ] In the card details, tap the link → "نقاطي" opens (view only: no redeem buttons).
- [ ] Mark another test order Delivered → within about a minute the card shows the new points (Wallet may refresh it a little later on the phone).
- [ ] Dashboard → add 5 points manually → card updates. Deduct 5 → updates. Redeem a reward from "نقاطي" → updates. Cancel the redemption → points return and the card updates.
- [ ] Dashboard → search the member number (`MC-…`) or the QR text → finds the customer.
- [ ] Nearby: it needs notifications + precise location enabled for Wallet, and Google decides when to show it. Not guaranteed.
- [ ] After all of this works, tell me. Only then is Google Wallet considered ready.

## 7. Going public

In the Pay & Wallet Console request **publishing access** (business profile and the class review). Until Google approves it, only test accounts can save the card.

## 8. If something is wrong

| Dashboard says | Meaning / fix |
|---|---|
| `GOOGLE_WALLET_ISSUER_ID is missing` / `…SERVICE_ACCOUNT_JSON is missing` | the variable is not set in Render (or Render was not redeployed) |
| service account "not valid JSON" / "key invalid" | the pasted JSON was cut or changed: paste the whole file again, or use the `_B64` variable |
| Google refused access (`not_allowed`) | invite the service account e-mail as **Developer** in the Pay & Wallet Console |
| Google rejected the service account key (`token_failed`) | wrong or deleted key: create a new key and update the variable |
| button hidden for customers | read the reason in the status list: database / credentials / loyalty off / Wallet off |
| "Last error from Google …" | Google's own message for the last failed update; fix the cause, the card retries by itself |

To stop everything: untick **Turn on the Google Wallet card** and Save. Cards already in customers' wallets stay but are no longer updated.
