# Concierge Highlights — Cloudflare Workers Deployment Kit

Guest-facing, zero-CTA, non-scrollable Bootstrap 5 / HTML5 / CSS3 **Concierge Highlights** slider hosted on **Cloudflare Workers + Static Assets + Workers KV** ($0/month free tier).

## Quick Deploy (Windows PowerShell)

```powershell
# 1. Unzip and enter folder
cd concierge-highlights-cloudflare

# 2. Authenticate once with Cloudflare (if not already logged in)
npx wrangler login

# 3. Create KV namespace, generate types, and deploy
.\deploy.ps1
```

## Daily Live Feed Sync (`POST /api/sync`)

Set a bearer secret once:

```powershell
npx wrangler secret put SYNC_TOKEN
```

Push any updated JSON payload (`public/feed.json` format) with automatic 24-hour KV TTL and `Asia/Dubai` (`+04:00`) edge auto-expiry:

```powershell
$token = Read-Host "Enter SYNC_TOKEN" -AsSecureString
$plain = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($token))
Invoke-RestMethod -Method Post `
  -Uri "https://concierge-highlights.<your-subdomain>.workers.dev/api/sync" `
  -Headers @{ Authorization = "Bearer $plain"; "Content-Type" = "application/json" } `
  -InFile ".\public\feed.json"
```

## Endpoints

- `GET /` — Serves `public/index.html` (auto-fetches `/api/feed` on load and every 24h; instant embedded fallback offline)
- `GET /api/feed` — Returns active highlights from `GUEST_UPDATES` KV (or `public/feed.json` fallback) with `Asia/Dubai` expiry pruning
- `POST /api/sync` — Bearer-authenticated daily feed update (24h KV TTL)
- `GET /healthz` — JSON health check with current Dubai date
