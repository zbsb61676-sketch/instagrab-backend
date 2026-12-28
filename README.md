# InstaGrab Backend (Standalone Service)

Completely independent Node.js (`Express` + built-in `node:sqlite`) backend for the **InstaGrab Edge extension**, separate from your USDT Payment Verifier server.

- **Default Port:** `4000` (`http://127.0.0.1:4000`)
- **Database:** `./data/instagrab.db` (separate from the payment server's DB)
- **Admin Dashboard:** `http://127.0.0.1:4000/admin` (keyless on direct localhost only)
- **Payment Link Integration:** Receives signed HMAC-SHA256 webhooks from your USDT Payment Verifier (`POST /webhooks/usdt-pay`) and automatically issues/registers `IGPRO-XXXX-XXXX-XXXX` license keys.

## Quick Start

```powershell
cd instagrab-backend
npm.cmd install
npm.cmd run keygen
Copy-Item .env.example .env
# Set ADMIN_API_KEY, LICENSE_TOKEN_SECRET, and PAYMENT_WEBHOOK_SECRET (matching root .env WEBHOOK_SECRET)
npm.cmd test
npm.cmd start
```

## Endpoints

| Route | Auth | Purpose |
| --- | --- | --- |
| `GET /health` | Public | Liveness & webhook status |
| `POST /webhooks/usdt-pay` | HMAC-SHA256 | Receives `invoice.paid` / `invoice.paid_late` from USDT Pay server |
| `POST /licenses/verify` | Public (rate-limited) | Verifies key, enforces device seats (`max 2`), returns signed token |
| `POST /licenses/deactivate` | Public (rate-limited) | Releases a device seat |
| `GET /ext/config` | Public | Remote price label, promo banner, version & payment toggles |
| `POST /ext/report` | Public (rate-limited) | Anonymous sanitized & deduplicated error reports |
| `GET/POST/PATCH /api/v1/*` | `ADMIN_API_KEY` | Issue keys, revoke/restore, reset seats, edit config, manage reports |
| `GET /admin` | Localhost bridge | Coterie web dashboard |
