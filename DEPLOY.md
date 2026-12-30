# Jaiswal Utensils — Deploy Notes

Last update: 2026-12-29

## Live site
- Shop: https://jaiswal-utensils-production-716a54c6.up.railway.app
- Admin: https://jaiswal-utensils-production-716a54c6.up.railway.app/admin
- Host: Railway Free plan (no card). Service sleeps after idle, wakes on next visit.
- Repo: https://github.com/hammeronline0-sudo/jaiswal-utensils (branch `main`)

## Railway setup (done)
- Project: `positive-bravery`, environment `production`
- Service: `jaiswal-utensils` (built from Dockerfile, Node 22)
- Volume: `jaiswal-utensils-data`, mount path `/var/data`

### Variables
```
COD_LIMIT="1000"
DB_PATH="/var/data/shop.db"
UPLOAD_DIR="/var/data/uploads"
HOST="0.0.0.0"
NODE_ENV="production"
ADMIN_EMAIL="jaiswalutensils@gmail.com"
ADMIN_PASSWORD="<owner's strong password>"
PUBLIC_URL="https://jaiswal-utensils-production-716a54c6.up.railway.app"
```
- Do not set `PORT` or `NODE_VERSION` in Railway. Railway gives the port.
- Admin login uses `ADMIN_EMAIL` and `ADMIN_PASSWORD` from the Variables tab (Raw Editor).

## Custom domain (not done yet)
- Old site: `www.jaiswalutensils.store` CNAME points to Freebuff Sites (old single-product page).
- Railway automatic DNS setup failed. Set DNS by hand.
- Add `www.jaiswalutensils.store` under Railway service Settings → Networking → Custom Domain.
- Then replace the `www` CNAME with the target Railway shows, and add the TXT record Railway shows.
- After DNS works, add the root domain `jaiswalutensils.store` (redirect or custom domain).
- Test both `http://` and `https://` after the change.

## Providers still missing
These need the owner's accounts and keys. Until then the shop runs with COD only:
- Google login: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
- SMS OTP: SMS provider keys
- Online payment (Razorpay/Cashfree): API keys
- Email (Resend): API key
- WhatsApp Business API: token and phone number ID

## Local run
```
npm install
npm start
```
Node 22+ is needed for `node:sqlite`.

## Files that matter
- `server.js` — routes, listens on `HOST` and `PORT`
- `src/services.js` — config and providers
- `src/db.js` — SQLite path from `DB_PATH`
- `src/uploads.js` — upload folder from `UPLOAD_DIR`
- `Dockerfile` — Node 22 Alpine image
- `render.yaml` — old Render blueprint, not used now
