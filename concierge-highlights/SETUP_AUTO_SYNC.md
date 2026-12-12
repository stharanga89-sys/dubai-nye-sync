# Automated Live Daily Highlights Sync (`dubai-nye-sync`)

Drop the two files in this archive into the root of `stharanga89-sys/dubai-nye-sync`:
1. `concierge-highlights/scripts/generate-daily-feed.mjs`
2. `.github/workflows/sync-concierge-highlights.yml`

## One-Time Setup

Add your free-tier Google AI Studio `GEMINI_API_KEY` as a repository secret (your `CONCIERGE_SYNC_TOKEN` secret is already set):

```bash
gh secret set GEMINI_API_KEY
```

Commit and push to `main`, then run a live verification test:

```bash
git add concierge-highlights/scripts/generate-daily-feed.mjs .github/workflows/sync-concierge-highlights.yml
git commit -m "Automate daily grounded Concierge Highlights generation and Cloudflare sync"
git push origin main
gh workflow run sync-concierge-highlights.yml --ref main
```

## What Happens Automatically Every Morning at 07:00 GST (`0 3 * * *` UTC)

1. Calls Gemini with live Google Search Grounding anchored strictly to today's `Asia/Dubai` date.
2. Curates 5–7 verified guest-facing Dubai luxury lifestyle, dining, event, and festive highlights (blocking weather, RTA, and expired events).
3. Validates the schema and commits `concierge-highlights/public/feed.json` to `main`.
4. POSTs the fresh payload directly to `https://concierge-highlights.stharanga89.workers.dev/api/sync` (24-hour KV TTL) and verifies `GET /api/feed`.
