#!/usr/bin/env python3
"""Daily Dubai NYE 2026/27 zero-dependency live scraper & delta sync.

Scrapes live NYE listings and official alert monitors:
  - https://newyeardubai.ae/
  - https://festive.fivehotelsandresorts.com/
  - https://www.uncoverdxb.com/new-years-eve/
  - https://www.rta.ae/wps/portal/rta/ae/home/news-and-media/all-news
  - https://mediaoffice.ae/en/news

Deduplicates against https://dubai-concierge.stharanga89.workers.dev/api/listings.json
and POSTs delta payloads {"items": [...], "morningChangelog": [...]} to /api/sync
using Bearer SYNC_TOKEN. Automatically stops after 2026-12-31 (GST).
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import json
import os
import sys
from pathlib import Path
from typing import Any

# Allow running as `python3 scripts/sync_nye.py` from repo root or scripts/
sys.path.insert(0, str(Path(__file__).resolve().parent))

from scrapers.alerts import monitor_mediaoffice, monitor_palm_monorail, monitor_rta
from scrapers.common import (
    Deduplicator,
    ScraperResult,
    fetch_json,
    format_gst_stamp,
    normalize_url,
    now_gst,
    post_json,
)
from scrapers.emaar_monitor import monitor_emaar
from scrapers.five_festive import scrape_five_festive
from scrapers.newyeardubai import scrape_newyeardubai
from scrapers.platinumlist import scrape_platinumlist
from scrapers.uncoverdxb import scrape_uncoverdxb
from scrapers.whatson_rss import monitor_whatson_rss

CUTOFF_DATE_GST = dt.date(2026, 12, 31)
DEFAULT_LISTINGS_URL = "https://dubai-concierge.stharanga89.workers.dev/api/listings.json"
DEFAULT_SYNC_URL = "https://dubai-concierge.stharanga89.workers.dev/api/sync"


def _env_bool(name: str, default: bool = False) -> bool:
    val = os.environ.get(name)
    if val is None:
        return default
    return val.strip().lower() in ("1", "true", "yes", "on")


def _write_step_summary(markdown: str) -> None:
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not summary_path:
        return
    try:
        with open(summary_path, "a", encoding="utf-8") as fh:
            fh.write(markdown.rstrip() + "\n")
    except OSError as exc:
        print(f"Warning: could not write GITHUB_STEP_SUMMARY: {exc}", file=sys.stderr)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Dubai NYE 2026/27 live scraper & delta sync")
    parser.add_argument(
        "--listings-url",
        default=os.environ.get("LISTINGS_URL", DEFAULT_LISTINGS_URL),
        help="Live listings.json endpoint to deduplicate against",
    )
    parser.add_argument(
        "--sync-url",
        default=os.environ.get("SYNC_URL", DEFAULT_SYNC_URL),
        help="Target /api/sync endpoint for delta POSTs",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        default=_env_bool("DRY_RUN", False),
        help="Scrape and deduplicate without POSTing to /api/sync",
    )
    parser.add_argument(
        "--force-post",
        action="store_true",
        default=_env_bool("FORCE_POST", False),
        help="POST to /api/sync even if 0 deltas were found (refreshes sync timestamp)",
    )
    parser.add_argument(
        "--ignore-cutoff",
        action="store_true",
        default=_env_bool("IGNORE_CUTOFF", False),
        help="Bypass the 2026-12-31 GST auto-stop guard",
    )
    parser.add_argument(
        "--output-json",
        default="",
        help="Optional path to write the computed delta JSON payload",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    gst_now = now_gst()
    stamp = format_gst_stamp(gst_now)

    # 1. Auto-stop guard after 2026-12-31 GST
    if gst_now.date() > CUTOFF_DATE_GST and not args.ignore_cutoff:
        msg = (
            f"Auto-stopped: current GST date is {gst_now.date().isoformat()}, "
            f"which is after the {CUTOFF_DATE_GST.isoformat()} NYE 2026/27 cutoff."
        )
        print(msg)
        _write_step_summary(f"## Daily NYE Sync — Auto-Stopped\n\n{msg}\n")
        return 0

    print(f"=== Dubai NYE 2026/27 Live Sync ({stamp}) ===")
    print(f"Listings source: {args.listings_url}")

    # 2. Fetch live listings.json baseline for deduplication
    try:
        live_data = fetch_json(args.listings_url, timeout=25)
        existing_items = live_data.get("items") or []
        if not isinstance(existing_items, list):
            raise ValueError("listings.json 'items' field is not a list")
    except Exception as exc:
        print(f"ERROR: Failed to fetch live listings.json: {exc}", file=sys.stderr)
        return 1

    print(f"Loaded {len(existing_items)} existing live listings for deduplication.")
    existing_urls = {normalize_url(it.get("url", "")) for it in existing_items if it.get("url")}
    existing_by_id = {it["id"]: it for it in existing_items if it.get("id")}
    dedup = Deduplicator(existing_items)

    # 3. Execute all 9 live scrapers / official monitors concurrently
    tasks = [
        ("rta.ae", monitor_rta),
        ("mediaoffice.ae", monitor_mediaoffice),
        ("mydubainewyear.emaar.com", lambda: monitor_emaar(existing_by_id)),
        ("palmmonorail.com", lambda: monitor_palm_monorail(existing_by_id)),
        ("dubai.platinumlist.net", scrape_platinumlist),
        ("newyeardubai.ae", lambda: scrape_newyeardubai(existing_urls)),
        ("festive.fivehotelsandresorts.com", lambda: scrape_five_festive(existing_urls)),
        ("uncoverdxb.com/new-years-eve/", scrape_uncoverdxb),
        ("whatson.ae/feed/", monitor_whatson_rss),
    ]

    results_by_name: dict[str, ScraperResult] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=9) as pool:
        future_map = {pool.submit(fn): name for name, fn in tasks}
        for fut in concurrent.futures.as_completed(future_map):
            name = future_map[fut]
            try:
                results_by_name[name] = fut.result()
            except Exception as exc:
                results_by_name[name] = ScraperResult(
                    source=name, url="", ok=False, error=f"{type(exc).__name__}: {exc}"
                )

    # Process results in deterministic priority order
    ordered_names = [name for name, _ in tasks]
    delta_items: list[dict[str, Any]] = []
    changelog: list[str] = []
    source_stats: list[dict[str, Any]] = []
    any_source_ok = False

    for name in ordered_names:
        res = results_by_name[name]
        if res.ok:
            any_source_ok = True
        new_count = 0
        upd_count = 0
        dup_count = 0

        for raw_cand in res.candidates:
            cand = dict(raw_cand)
            force_reason = cand.pop("_force_update_reason", None)

            if force_reason:
                delta_items.append(cand)
                upd_count += 1
                changelog.append(f"[{res.source}] Updated {cand['title']}: {force_reason}")
                continue

            kind, existing, reasons = dedup.classify(cand)
            if kind == "new":
                dedup.register(cand)
                delta_items.append(cand)
                new_count += 1
                changelog.append(
                    f"[{res.source}] New {cand['tab']} listing: {cand['title']} ({cand['price']})"
                )
            elif kind == "update" and existing is not None:
                # Preserve existing canonical ID so Worker merges in-place
                merged = dict(existing)
                merged.update(
                    {
                        "price": cand["price"],
                        "time": cand.get("time") or existing.get("time"),
                        "status": cand["status"],
                        "morningNote": f"Updated ({stamp}): {', '.join(reasons)} via {res.source}",
                    }
                )
                delta_items.append(merged)
                upd_count += 1
                changelog.append(
                    f"[{res.source}] Updated {merged['title']}: {', '.join(reasons)}"
                )
            else:
                dup_count += 1

        source_stats.append(
            {
                "source": res.source,
                "ok": res.ok,
                "error": res.error,
                "scanned": res.scanned_count,
                "candidates": len(res.candidates),
                "new": new_count,
                "updated": upd_count,
                "deduped": dup_count,
                "notes": res.notes,
            }
        )

    # 4. Print structured report
    print("\n--- Source Breakdown ---")
    for st in source_stats:
        status_txt = "OK" if st["ok"] else f"ERR ({st['error']})"
        print(
            f"  {st['source']:<34} | {status_txt:<10} | scanned={st['scanned']:<3} "
            f"candidates={st['candidates']:<3} new={st['new']:<2} updated={st['updated']:<2} deduped={st['deduped']}"
        )
        for note in st["notes"]:
            print(f"    -> {note}")

    if not any_source_ok:
        print("ERROR: All 5 scrapers/monitors failed.", file=sys.stderr)
        return 1

    payload = {
        "items": delta_items,
        "morningChangelog": changelog,
    }

    if args.output_json:
        with open(args.output_json, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2, ensure_ascii=False)
        print(f"\nWrote delta payload to {args.output_json}")

    print(f"\nTotal deltas: {len(delta_items)} items ({len(changelog)} changelog entries)")
    for item in delta_items[:30]:
        print(f"  + [{item['tab']}] {item['id']} | {item['title']} | {item['district']} | {item['price']}")
    if len(delta_items) > 30:
        print(f"  ... and {len(delta_items) - 30} more")

    # 5. Build GitHub Actions step summary
    md_lines = [
        f"## Daily NYE Dubai 2026/27 Sync ({stamp})",
        "",
        f"- **Existing live listings:** {len(existing_items)}",
        f"- **Delta items ready:** {len(delta_items)}",
        f"- **Mode:** `{'dry-run' if args.dry_run else 'live'}`",
        "",
        "| Source | Status | Scanned | Candidates | New | Updated | Deduped |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: |",
    ]
    for st in source_stats:
        icon = "OK" if st["ok"] else f"ERR: {st['error']}"
        md_lines.append(
            f"| `{st['source']}` | {icon} | {st['scanned']} | {st['candidates']} | "
            f"{st['new']} | {st['updated']} | {st['deduped']} |"
        )

    if changelog:
        md_lines.append("")
        md_lines.append("### Delta Changelog")
        for line in changelog[:40]:
            md_lines.append(f"- {line}")
        if len(changelog) > 40:
            md_lines.append(f"- _...and {len(changelog) - 40} more_")

    # 6. POST delta to /api/sync
    sync_status_msg = ""
    if args.dry_run:
        sync_status_msg = "Dry-run enabled: skipped POST to `/api/sync`."
        print(f"\n{sync_status_msg}")
    elif not delta_items and not args.force_post:
        sync_status_msg = "Zero new/updated deltas detected: skipped POST to `/api/sync`."
        print(f"\n{sync_status_msg}")
    else:
        token = os.environ.get("SYNC_TOKEN", "").strip()
        if not token:
            err_msg = (
                "ERROR: SYNC_TOKEN environment variable is empty. "
                "Add SYNC_TOKEN under GitHub Repository Settings -> Secrets and variables -> Actions."
            )
            print(f"\n{err_msg}", file=sys.stderr)
            md_lines.append("")
            md_lines.append(f"> **Sync Failed:** {err_msg}")
            _write_step_summary("\n".join(md_lines))
            return 1

        print(f"\nPOSTing {len(delta_items)} delta item(s) to {args.sync_url} ...")
        status_code, resp_text = post_json(
            args.sync_url,
            payload,
            headers={"Authorization": f"Bearer {token}"},
            timeout=35,
            retries=1,
        )
        print(f"Sync HTTP {status_code}: {resp_text[:500]}")
        if status_code < 200 or status_code >= 300:
            md_lines.append("")
            md_lines.append(f"> **Sync Failed:** HTTP {status_code} — `{resp_text[:300]}`")
            _write_step_summary("\n".join(md_lines))
            return 1

        try:
            resp_json = json.loads(resp_text)
            if resp_json.get("ok") is False:
                print(f"ERROR: /api/sync returned ok=false: {resp_text}", file=sys.stderr)
                return 1
            sync_status_msg = (
                f"POST `/api/sync` succeeded (HTTP {status_code}): "
                f"`itemCount={resp_json.get('itemCount')}`, "
                f"`lastSyncedLabel={resp_json.get('lastSyncedLabel')}`"
            )
        except json.JSONDecodeError:
            sync_status_msg = f"POST `/api/sync` succeeded (HTTP {status_code})."

    md_lines.append("")
    md_lines.append(f"**Result:** {sync_status_msg}")
    _write_step_summary("\n".join(md_lines))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
