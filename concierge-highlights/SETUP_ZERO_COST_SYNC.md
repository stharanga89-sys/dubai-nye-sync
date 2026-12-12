# Zero-Cost Daily Auto-Sync Setup ($0 Forever — No AI API Keys)

This drop-in update replaces any paid AI API dependency with a **100% free, zero-billing** live RSS aggregator running on GitHub Actions.

## What's Inside
- `concierge-highlights/scripts/generate-daily-feed.mjs` — Zero-dependency Node 20 script that fetches live public RSS feeds (Time Out Dubai, What's On Dubai, Secret Dubai, Caterer Middle East), filters out weather/RTA/sponsored/non-Dubai items, prunes expired highlights by `Asia/Dubai` date, merges fresh highlights with active seasonal items, and writes `concierge-highlights/public/feed.json`.
- `.github/workflows/sync-concierge-highlights.yml` — Runs daily at **07:00 GST** (`03:00 UTC`), generates the fresh feed, commits `concierge-highlights/public/feed.json`, pushes to `https://concierge-highlights.stharanga89.workers.dev/api/sync`, and verifies `GET /api/feed`.

## Setup (No New Secrets Needed)
`CONCIERGE_SYNC_TOKEN` is already configured in `stharanga89-sys/dubai-nye-sync`.

1. Unzip into the root of `stharanga89-sys/dubai-nye-sync` (leaves your `wrangler.jsonc` and `tsconfig.json` untouched).
2. Commit and push to `main`:
   ```bash
   git add concierge-highlights/scripts/generate-daily-feed.mjs .github/workflows/sync-concierge-highlights.yml
   git commit -m "Automate zero-cost daily Dubai highlights via live RSS"
   git push origin main
   ```
3. Run a live test:
   ```bash
   gh workflow run sync-concierge-highlights.yml --ref main
   ```
