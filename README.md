# Dubai NYE 2026/27 Daily Sync

Automated daily `07:00 AM GST` (`03:00 UTC`) GitHub Actions workflow (`.github/workflows/daily-nye-sync.yml`) that runs zero-dependency Python 3.12 live scrapers and official monitors across **9 live sources**, deduplicates against the live Dubai Concierge edge feed, and POSTs deltas to `/api/sync`.

## Live Sources (9 Zero-Dependency Monitors)

- **Venue, Gala, Concert & Nightlife Scrapers**
  - `https://dubai.platinumlist.net/new-years-eve` (`/new-years-eve`, `/new-years-eve-concerts`, `/new-years-eve-parties` — live Dec 31 ticketed concerts, galas & parties)
  - `https://newyeardubai.ae/` (confirmed 2026/27 venues, skipping unconfirmed prior-year baselines)
  - `https://festive.fivehotelsandresorts.com/` (FIVE Palm, FIVE JBR, FIVE JVC Dec 31 NYE experiences via HTML + WP-JSON + detail pages)
  - `https://www.uncoverdxb.com/new-years-eve/` (structured Dubai-wide NYE event directory)
- **Official NYE 2026/27 & Breaking Alert Monitors**
  - `https://mydubainewyear.emaar.com/en/` (Burj Park, Public Viewing Areas, Dubai Mall rules, FAQ — detects page updates, badge collection point releases, sold-out status & new subpages)
  - `https://www.rta.ae/wps/portal/rta/ae/home/news-and-media/all-news` (RTA road closures, Dubai Metro timings, shuttles, traffic plans)
  - `https://mediaoffice.ae/en/news` (Government of Dubai Media Office live newsroom API + HTML fallback)
  - `https://www.palmmonorail.com/train-times` (Palm Monorail Dec 31 extended NYE operating hours monitor)
  - `https://whatson.ae/tag/new-years-eve/feed/` (What's On Dubai NYE RSS feeds for breaking Dubai fireworks, concert & event announcements)

## Deduplication & Delta Sync

1. Fetches live baseline from `https://dubai-concierge.stharanga89.workers.dev/api/listings.json`.
2. Deduplicates by exact `id`, normalized URL, composite venue title segments, curated description coverage, and token overlap.
3. Detects both **new** listings/alerts and meaningful **updates** (price changes, `pending -> confirmed` transitions, Emaar page/badge/sold-out updates).
4. POSTs `{"items": [...], "morningChangelog": [...]}` to `https://dubai-concierge.stharanga89.workers.dev/api/sync` using `Authorization: Bearer $SYNC_TOKEN`.
5. Automatically stops after **`2026-12-31` (GST)** and disables the scheduled workflow on the first post-cutoff cron trigger.

## Setup

Add the repository Actions secret:

1. Go to **Settings → Secrets and variables → Actions → New repository secret**
2. Name: `SYNC_TOKEN`
3. Value: Your Dubai Concierge sync bearer token

## Local Usage (Zero Dependencies)

```bash
# Dry run (scrapes all 9 live sources & deduplicates without POSTing)
python3 scripts/sync_nye.py --dry-run

# Live delta sync
SYNC_TOKEN=... python3 scripts/sync_nye.py
```
