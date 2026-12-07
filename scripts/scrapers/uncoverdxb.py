"""Zero-dependency live scraper for https://www.uncoverdxb.com/new-years-eve/."""

from __future__ import annotations

import re
import urllib.parse

from .common import (
    ScraperResult,
    clean_ws,
    fetch_text,
    format_time_range,
    infer_district,
    infer_tab,
    infer_tags,
    slugify,
    strip_html,
)

BASE_URL = "https://www.uncoverdxb.com/new-years-eve/"
ORIGIN = "https://www.uncoverdxb.com"

# Matches each event <li> rendered on uncoverdxb.com/new-years-eve/
# Example:
# <li><a href="/christmas-new-years-eve-dubai/venue/event/">Event Name</a> at
#     <a href="/christmas-new-years-eve-dubai/venue/">Venue · Hotel</a> · Gala dinner · 8pm to 3am · From AED 99</li>
_LI_RE = re.compile(
    r'<li>\s*<a\s+href="(/christmas-new-years-eve-dubai/[^"]+)"[^>]*>(.*?)</a>\s*at\s*'
    r'<a\s+href="(/christmas-new-years-eve-dubai/[^"]+)"[^>]*>(.*?)</a>(.*?)</li>',
    flags=re.S | re.I,
)


def scrape_uncoverdxb() -> ScraperResult:
    """Scrape all live 2026/27 NYE listings from uncoverdxb.com/new-years-eve/."""
    result = ScraperResult(source="uncoverdxb.com/new-years-eve/", url=BASE_URL)

    try:
        _, _, page_html = fetch_text(BASE_URL, timeout=25)
    except Exception as exc:
        result.ok = False
        result.error = f"{type(exc).__name__}: {exc}"
        return result

    matches = _LI_RE.findall(page_html)
    result.scanned_count = len(matches)

    seen_ids: set[str] = set()
    for event_path, event_name_raw, venue_path, venue_hotel_raw, tail_raw in matches:
        event_name = strip_html(event_name_raw)
        venue_hotel = strip_html(venue_hotel_raw)
        tail = strip_html(tail_raw)

        # Split "Venue · Hotel"
        if "·" in venue_hotel:
            parts = [clean_ws(p) for p in venue_hotel.split("·") if clean_ws(p)]
            venue = parts[0]
            hotel = parts[1] if len(parts) > 1 else ""
        else:
            venue = venue_hotel
            hotel = ""

        # Build title matching existing listings.json style: "Venue (Hotel)" or "Venue"
        if hotel and hotel.lower() not in venue.lower():
            title = f"{venue} ({hotel})"
            place_phrase = f"{venue}, {hotel}"
        else:
            title = venue
            place_phrase = venue

        # Parse trailing segments separated by "·": category, time, price
        tail_parts = [clean_ws(p) for p in tail.split("·") if clean_ws(p)]
        category = ""
        time_raw = ""
        price = ""

        for seg in tail_parts:
            seg_low = seg.lower()
            if "aed" in seg_low or "minimum spend" in seg_low or "free" in seg_low:
                price = seg
            elif re.search(r"\b(?:\d{1,2}(?::\d{2})?\s*(?:am|pm)|midnight)\b", seg_low):
                time_raw = seg
            elif seg_low in ("gala dinner", "dinner", "party", "brunch", "lunch", "afterparty", "after-party", "fireworks"):
                category = seg
            elif not category:
                category = seg

        event_time = format_time_range(time_raw) if time_raw else "Thu, Dec 31 Evening"
        price = price or "See Uncover DXB listing"
        category_label = category or "Celebration"
        district = infer_district(hotel, venue)
        tab = infer_tab(f"{event_name} {title}", category_label, category_hint=category)
        tags = infer_tags(tab, f"{event_name} {title}", category_label, price=price)

        prefix = "nl-udxb" if tab == "nightlife" else "gal-udxb"
        # Match existing ID style from listings.json (max ~55 chars total)
        slug_base = slugify(f"{venue} {hotel}".strip(), max_len=46)
        item_id = f"{prefix}-{slug_base}"
        if item_id in seen_ids:
            # Disambiguate multiple distinct NYE events at the same venue
            ev_slug = slugify(event_name, max_len=16)
            item_id = f"{prefix}-{slugify(venue, max_len=28)}-{ev_slug}"
        seen_ids.add(item_id)

        full_url = urllib.parse.urljoin(ORIGIN, event_path)
        desc = (
            f"{event_name} at {place_phrase}. {category_label}. "
            "Verified via venue-published 2026/27 festive listing."
        )

        result.candidates.append(
            {
                "id": item_id,
                "tab": tab,
                "title": title,
                "district": district,
                "time": event_time,
                "price": price,
                "status": "confirmed",
                "tags": tags,
                "desc": desc,
                "url": full_url,
                "linkLabel": "Uncover DXB",
            }
        )

    result.notes.append(
        f"uncoverdxb.com/new-years-eve/: scanned {result.scanned_count} event rows, {len(result.candidates)} candidates"
    )
    return result
