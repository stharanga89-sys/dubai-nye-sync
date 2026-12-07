# Dubai NYE 2026/27 Daily Sync

Automated daily `07:00 AM GST` (`03:00 UTC`) GitHub Actions workflow (`.github/workflows/daily-nye-sync.yml`) that runs zero-dependency Python 3.12 live scrapers and alert monitors, deduplicates against the live Dubai Concierge edge feed, and POSTs deltas to `/api/sync`.

## Live Sources

- **Venue & Gala Scrapers**
  - `https://newyeardubai.ae/` (confirmed 2026/27 venues, skipping unconfirmed prior-year baselines)
  - `https://festive.fivehotelsandresorts.com/` (FIVE Palm, FIVE JBR, FIVE JVC Dec 31 NYE experiences via HTML + WP-JSON + detail pages)
  - `https://www.uncoverdxb.com/new-years-eve/` (structured NYE event directory)
- **Official NYE 2026/27 Alert Monitors**
  - `https://www.rta.ae/wps/portal/rta/ae/home/news-and-media/all-news` (RTA road closures, Metro timings, shuttles, traffic plans)
  - `https://mediaoffice.ae/en/news` (Government of Dubai Media Office live newsroom API + HTML fallback)

## Deduplication & Delta Sync

1. Fetches live baseline from `https://dubai-concierge.stharanga89.workers.dev/api/listings.json`.
2. Deduplicates by exact `id`, normalized URL, composite venue title segments, curated description coverage, and token overlap.
3. Detects both **new** listings/alerts and meaningful **updates** (price or `pending -> confirmed` transitions on already-tracked items).
4. POSTs `{"items": [...], "morningChangelog": [...]}` to `https://dubai-concierge.stharanga89.workers.dev/api/sync` using `Authorization: Bearer $SYNC_TOKEN`.
5. Automatically stops after **`2026-12-31` (GST)** and disables the scheduled workflow on the first post-cutoff cron trigger.

## Setup

Add the repository Actions secret:

1. Go to **Settings → Secrets and variables → Actions → New repository secret**
2. Name: `SYNC_TOKEN`
3. Value: Your Dubai Concierge sync bearer token

## Local Usage (Zero Dependencies)

```bash
# Dry run (scrapes live sites & deduplicates without POSTing)
python3 scripts/sync_nye.py --dry-run

# Live delta sync
SYNC_TOKEN=... python3 scripts/sync_nye.py
```
