"""Zero-dependency live NYE 2026/27 editorial alert monitor via What's On Dubai RSS feeds."""

from __future__ import annotations

import datetime as dt
import email.utils
import re
import xml.etree.ElementTree as ET
from typing import Any

from .common import (
    ScraperResult,
    ascii_fold,
    clean_ws,
    fetch_text,
    format_gst_stamp,
    infer_district,
    slugify,
    strip_html,
)

WHATSON_FEEDS = [
    "https://whatson.ae/tag/new-years-eve/feed/",
    "https://whatson.ae/tag/nye/feed/",
    "https://whatson.ae/feed/",
]

# Only surface breaking Dec 7+ 2026 Dubai NYE announcements (skip Nov/Oct archive roundups)
MIN_PUB_DATE = dt.date(2026, 12, 7)

_NYE_RE = re.compile(
    r"\b(?:new\s+year'?s?\s+eve|new\s+year\s+2027|nye\b|december\s+31|31\s+december|ring\s+in\s+2027|welcome\s+2027)\b",
    re.I,
)
_OTHER_EMIRATE_RE = re.compile(
    r"\b(?:abu\s+dhabi|ras\s+al\s+khaimah|\brak\b|sharjah|ajman|fujairah|al\s+ain|saadiyat|yas\s+island)\b",
    re.I,
)
_BREAKTHROUGH_RE = re.compile(
    r"\b(?:fireworks|drone\s+show|global\s+village|bluewaters|jbr|burj\s+khalifa|burj\s+al\s+arab|"
    r"road\s+closure|metro|rta|concert|headlin|gala|party|tickets|free\s+viewing|sold\s+out|countdown)\b",
    re.I,
)


def _parse_pub_date(raw: str) -> dt.date | None:
    if not raw:
        return None
    try:
        parsed = email.utils.parsedate_to_datetime(raw)
        return parsed.date()
    except (TypeError, ValueError):
        return None


def _classify_whatson_tab(title: str, desc: str) -> str:
    blob = ascii_fold(f"{title} {desc}")
    if any(k in blob for k in ("road closure", "metro", "rta", "traffic", "shuttle", "parking")):
        return "transit"
    if any(k in blob for k in ("fireworks", "drone show", "global village", "viewing area", "burj khalifa")):
        return "fireworks"
    if any(k in blob for k in ("concert", "dj", "party", "club", "headlin", "festival")):
        return "nightlife"
    return "galas"


def monitor_whatson_rss() -> ScraperResult:
    """Monitor What's On Dubai RSS feeds for breaking Dec 2026 Dubai NYE 2026/27 announcements."""
    result = ScraperResult(
        source="whatson.ae/feed/",
        url="https://whatson.ae/tag/new-years-eve/feed/",
    )

    seen_links: set[str] = set()
    feeds_ok = 0
    latest_date_str = ""
    stamp = format_gst_stamp()

    for feed_url in WHATSON_FEEDS:
        try:
            _, _, xml_text = fetch_text(feed_url, timeout=20, retries=1)
            root = ET.fromstring(xml_text)
            feeds_ok += 1
        except Exception:
            continue

        for item_el in root.findall(".//item"):
            title = clean_ws(item_el.findtext("title") or "")
            link = clean_ws(item_el.findtext("link") or "")
            pub_raw = clean_ws(item_el.findtext("pubDate") or "")
            desc_raw = item_el.findtext("description") or ""
            desc = strip_html(desc_raw)

            if not title or not link or link in seen_links:
                continue
            seen_links.add(link)
            result.scanned_count += 1

            pub_date = _parse_pub_date(pub_raw)
            if pub_date and (not latest_date_str or pub_date.isoformat() > latest_date_str):
                latest_date_str = pub_date.isoformat()

            if pub_date and pub_date < MIN_PUB_DATE:
                continue

            blob = ascii_fold(f"{title} {desc}")
            if not _NYE_RE.search(blob):
                continue
            if not _BREAKTHROUGH_RE.search(blob):
                continue
            # Ensure it's about Dubai, not exclusively another emirate
            if _OTHER_EMIRATE_RE.search(blob) and "dubai" not in blob:
                continue

            tab = _classify_whatson_tab(title, desc)
            prefix = {
                "fireworks": "fw-wo",
                "transit": "tr-wo",
                "nightlife": "nl-wo",
                "galas": "gal-wo",
            }[tab]
            clean_desc = desc[:237].rstrip() + "..." if len(desc) > 240 else desc
            if not clean_desc:
                clean_desc = f"Breaking Dubai NYE 2026/27 update reported by What's On Dubai: {title}."

            date_label = pub_date.strftime("%-d %b %Y") if pub_date else "Dec 2026"
            district = infer_district(title, desc, default="Dubai")
            tags = ["family"] if tab in ("fireworks", "transit") else []
            if "free" in blob and "alcohol-free" not in blob:
                tags.append("free")

            result.candidates.append(
                {
                    "id": f"{prefix}-{slugify(title, max_len=42)}",
                    "tab": tab,
                    "title": title,
                    "district": district,
                    "time": f"Reported {date_label}",
                    "price": "See What's On Update",
                    "status": "confirmed",
                    "tags": tags,
                    "desc": clean_desc,
                    "url": link,
                    "linkLabel": "What’s On Dubai",
                    "morningNote": f"Breaking NYE update ({stamp}): What's On Dubai",
                }
            )

    if feeds_ok == 0:
        result.ok = False
        result.error = "Unable to reach whatson.ae RSS feeds"
    else:
        result.notes.append(
            f"whatson.ae/feed/: scanned {result.scanned_count} unique RSS items across {feeds_ok}/3 feeds "
            f"(latest: {latest_date_str or 'n/a'}), {len(result.candidates)} new Dec 7+ Dubai NYE hits"
        )
    return result
