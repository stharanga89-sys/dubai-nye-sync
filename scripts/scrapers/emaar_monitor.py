"""Zero-dependency official monitor for https://mydubainewyear.emaar.com/."""

from __future__ import annotations

import datetime as dt
import re
from typing import Any

from .common import (
    ScraperResult,
    clean_ws,
    fetch_text,
    format_gst_stamp,
    slugify,
    strip_html,
)

EMAAR_HOME = "https://mydubainewyear.emaar.com/en/"

# Official Emaar NYE 2027 pages mapped to existing curated item IDs in listings.json
EMAAR_TRACKED_PAGES: list[dict[str, str]] = [
    {
        "url": "https://mydubainewyear.emaar.com/en/new-years-eve-at-burj-park/",
        "target_id": "fw-burj-park",
        "label": "Emaar Burj Park",
        "baseline_mod": "2026-11-26",
    },
    {
        "url": "https://mydubainewyear.emaar.com/en/public-viewing-areas/",
        "target_id": "fw-burj-public",
        "label": "Emaar Public Zones",
        "baseline_mod": "2026-11-30",
    },
    {
        "url": "https://mydubainewyear.emaar.com/en/dubai-mall/",
        "target_id": "fw-dubai-mall",
        "label": "Dubai Mall Rules",
        "baseline_mod": "2026-11-30",
    },
    {
        "url": "https://mydubainewyear.emaar.com/en/faq/",
        "target_id": "tr-downtown",
        "label": "Emaar FAQ",
        "baseline_mod": "2026-10-30",
    },
]

# Known baseline Emaar subpages so we detect brand-new NYE 2027 subpages/announcements
KNOWN_EMAAR_SLUGS = {
    "comments",
    "dubai-mall",
    "emaar-residences",
    "faq",
    "feed",
    "hotels",
    "new-years-eve",
    "new-years-eve-at-burj-park",
    "public-viewing-areas",
    "restaurants",
    "privacy-policy",
    "terms-and-conditions",
    "contact-us",
    "watch-live",
    "our-legacy",
    "event-schedule",
    "plan-your-visit",
    "the-show",
}


def _extract_modified_date(html: str) -> str:
    m = re.search(
        r'article:modified_time"[^>]*content="(\d{4}-\d{2}-\d{2})|dateModified"\s*:\s*"(\d{4}-\d{2}-\d{2})',
        html,
    )
    if not m:
        return ""
    return m.group(1) or m.group(2) or ""


def monitor_emaar(existing_by_id: dict[str, dict[str, Any]] | None = None) -> ScraperResult:
    """Monitor mydubainewyear.emaar.com for Downtown NYE 2027 updates, badge points & sold-out alerts."""
    result = ScraperResult(source="mydubainewyear.emaar.com", url=EMAAR_HOME)
    existing_by_id = existing_by_id or {}
    stamp = format_gst_stamp()

    pages_ok = 0
    updates_found = 0
    new_subpages: list[str] = []

    # 1. Check homepage for newly published subpages
    try:
        _, _, home_html = fetch_text(EMAAR_HOME, timeout=20, retries=1)
        pages_ok += 1
        result.scanned_count += 1
        for m in re.finditer(r'https://mydubainewyear\.emaar\.com/en/([a-z0-9-]+)/', home_html):
            slug = m.group(1)
            if slug not in KNOWN_EMAAR_SLUGS and slug not in new_subpages:
                new_subpages.append(slug)
    except Exception as exc:
        result.notes.append(f"Emaar homepage warning: {exc}")

    # 2. Check all 4 official tracked Downtown/Burj Park pages for fresh updates
    for page in EMAAR_TRACKED_PAGES:
        try:
            _, _, html = fetch_text(page["url"], timeout=20, retries=1)
            pages_ok += 1
            result.scanned_count += 1
        except Exception:
            continue

        mod_date = _extract_modified_date(html)
        text = strip_html(html)
        low = text.lower()
        existing = existing_by_id.get(page["target_id"])
        existing_note = (existing or {}).get("morningNote", "")

        signals: list[str] = []
        if mod_date and mod_date > page["baseline_mod"]:
            if mod_date not in existing_note:
                signals.append(f"page updated {mod_date}")
        if page["target_id"] == "fw-burj-park":
            if "sold out" in low and "sold out" not in existing_note.lower():
                signals.append("Burj Park tickets marked SOLD OUT")
            if (
                "exact badge collection point will be announced" not in low
                and "badge" in low
                and "badge location published" not in existing_note.lower()
            ):
                signals.append("Dubai Mall badge collection location published")

        if signals and existing is not None:
            updates_found += 1
            updated = dict(existing)
            updated["morningNote"] = (
                f"Emaar update ({stamp}): {'; '.join(signals)}"
            )
            # Mark explicitly so sync_nye treats it as an official monitor update
            updated["_force_update_reason"] = "; ".join(signals)
            result.candidates.append(updated)

    # 3. Emit any newly discovered official Emaar NYE 2027 subpages
    for slug in new_subpages:
        url = f"https://mydubainewyear.emaar.com/en/{slug}/"
        try:
            _, _, sub_html = fetch_text(url, timeout=15, retries=1)
        except Exception:
            continue
        h1_m = re.search(r"<h1[^>]*>(.*?)</h1>", sub_html, re.S | re.I)
        title = strip_html(h1_m.group(1)) if h1_m else clean_ws(slug.replace("-", " ")).title()
        meta_m = re.search(
            r'<meta[^>]+name=["\']description["\'][^>]+content=["\']([^"\']+)["\']',
            sub_html,
            re.I,
        )
        desc = clean_ws(meta_m.group(1)) if meta_m else f"New official Emaar NYE 2027 announcement: {title}."
        tab = "transit" if any(k in slug for k in ("road", "parking", "metro", "shuttle", "badge", "access")) else "fireworks"
        result.candidates.append(
            {
                "id": f"fw-emaar-{slugify(slug, max_len=40)}",
                "tab": tab,
                "title": f"Emaar NYE 2027: {title}",
                "district": "Downtown Dubai",
                "time": "Thu, Dec 31",
                "price": "Official Update",
                "status": "confirmed",
                "tags": ["family"],
                "desc": desc[:250],
                "url": url,
                "linkLabel": "Emaar NYE Official",
                "morningNote": f"New Emaar page detected ({stamp}): {title}",
            }
        )

    if pages_ok == 0:
        result.ok = False
        result.error = "Unable to reach mydubainewyear.emaar.com"
    else:
        result.notes.append(
            f"mydubainewyear.emaar.com: checked {pages_ok} official pages, "
            f"{updates_found} updates, {len(new_subpages)} new subpages"
        )
    return result
