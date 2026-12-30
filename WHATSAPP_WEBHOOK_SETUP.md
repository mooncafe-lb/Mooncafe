# WhatsApp Cloud API webhook — PHASE 2 (receive only)

This adds ONE endpoint that receives Meta's notifications. **It cannot send a WhatsApp message** (no outbound code, no access token, no API client —
automated tests prove it). It does not register, migrate or change any phone number, and it does not touch the WhatsApp Business app or the Meta AI Agent.
Until the environment variables below are set, the endpoint is inert (it answers 503 and accepts nothing).

## The exact Callback URL

```
https://mooncafe-mdce.onrender.com/webhooks/whatsapp
```

## Environment variable names (set them yourself in Render → Environment; this ZIP changes nothing in Render)

| Name | What to put | Secret? |
|---|---|---|
| `WHATSAPP_VERIFY_TOKEN` | A long random string **you invent** (30+ characters, letters and digits). The same string goes into Meta's "Verify token" field. | yes |
| `WHATSAPP_APP_SECRET` | The **App Secret** of your Meta app (Meta App Dashboard → App settings → Basic → App secret). Used to check the signature of every event. | **YES** |
| `WHATSAPP_WEBHOOK_AUTO_OPTOUT` | Optional. Leave unset (off). `true` = a customer's exact STOP word (إيقاف / Stop / Unsubscribe …) is recorded as an opt-out in the consent ledger at once. Needs migration 010. | no |

Never put these values in GitHub, in the ZIP, in chat or in e-mail. They are read only by the server and never written to a log or an API answer.

## What the endpoint does

* `GET /webhooks/whatsapp` — Meta's verification handshake: answers `200` with the `hub.challenge` text only if `hub.mode=subscribe` and `hub.verify_token`
  equals `WHATSAPP_VERIFY_TOKEN` (compared in constant time). Anything else: `403`.
* `POST /webhooks/whatsapp` — event notifications. The `X-Hub-Signature-256` header must equal `sha256=` + HMAC-SHA256 of the **raw request bytes** with the
  app secret; otherwise `401` and nothing is read or acted on. The route is mounted **before** `express.json()` for that reason (a test checks the order).
* Valid events are acknowledged with `200`. Incoming messages and status updates (`sent`, `delivered`, `read`, `failed`) are validated, de-duplicated
  (Meta retries) and **counted in the log only**: e.g. `[whatsapp-webhook] event received: messages=1 statuses=delivered:2 ...`.
  Phone numbers, message texts, ids, tokens and signatures are never logged or stored. Unknown fields and odd payload shapes are ignored safely.
* Only if `WHATSAPP_WEBHOOK_AUTO_OPTOUT=true`: a message whose whole text is a STOP word records an opt-out (source `whatsapp_message`, recorded by
  `whatsapp-webhook`, evidence without the phone number). If the database fails the endpoint answers `500` so that Meta retries; a repeat of the same message
  or an already-unsubscribed customer records nothing more.
* Limits: 3 MB per request, rate limits per IP, `405` for other methods.

It deliberately stores nothing new (no migration is needed or included for it) and does not link status events to campaigns yet: Phase 1 campaigns are simulated.

## Setup steps (when YOU decide; nothing here has been deployed)

1. Review and upload this project to GitHub (Render redeploys; the endpoint is still inert).
2. In Render → Environment add `WHATSAPP_VERIFY_TOKEN` and `WHATSAPP_APP_SECRET` (leave `WHATSAPP_WEBHOOK_AUTO_OPTOUT` unset for now) → redeploy.
3. Check the handshake yourself (replace `YOUR_TOKEN`): open
   `https://mooncafe-mdce.onrender.com/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=YOUR_TOKEN&hub.challenge=12345`
   — it must show `12345`. A wrong token shows an error.
4. Meta App Dashboard → WhatsApp → Configuration → Webhook → Edit: paste the Callback URL and the Verify token → **Verify and save**.
5. Subscribe to the **messages** field only.
6. Use the dashboard's **Test** button for the `messages` field: Render logs should show `[whatsapp-webhook] event received: ...`.

## IMPORTANT — protecting the current number and the AI Agent

* Saving a callback URL in the app does **not** touch your phone number. But Meta delivers real events only for a WhatsApp Business Account that the app is
  subscribed to (the `subscribed_apps` call). **Do not subscribe the app to the WABA of the café's current number** until we have decided between a
  dedicated campaign number and Coexistence. Test with Meta's Test button or a separate test number only.
* A number that lives only in the WhatsApp Business app (not on the Cloud API) sends no webhooks at all.
* This endpoint listens to the `messages` field only; other fields (for example the Meta Business Agent's `standby` events) are acknowledged and ignored.
* It sends nothing, so it never takes over a conversation from the Meta AI Agent.
* Only one callback URL can be set per Meta app; if another provider already uses the same app's webhook, do not replace it without coordinating.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| "Verify and save" fails, the browser test shows `403` | the token in Meta differs from `WHATSAPP_VERIFY_TOKEN` |
| `503 not_configured` | the variable is missing, or Render was not redeployed after adding it |
| Events answer `401` | `WHATSAPP_APP_SECRET` is wrong (use the secret of the app that owns the webhook) |
| Events answer `500 misconfigured` | the route was mounted after `express.json()` (should not happen; a test guards it) |
| Verified but no events | the app is not subscribed to the WABA, or not live; or the number is not on the Cloud API |

## Tests

`node --test test/whatsapp-webhook.test.js` (also part of `node --test --test-concurrency=1 test/*.test.js`).
