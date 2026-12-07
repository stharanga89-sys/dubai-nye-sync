"""Zero-dependency live scraper for https://dubai.platinumlist.net/new-years-eve."""

from __future__ import annotations

import re
from typing import Any

from .common import (
    ScraperResult,
    ascii_fold,
    clean_ws,
    fetch_text,
    infer_district,
    infer_tab,
    infer_tags,
    slugify,
    strip_html,
)

PLATINUMLIST_HUBS = [
    ("https://dubai.platinumlist.net/new-years-eve/new-years-eve-concerts", "concert"),
    ("https://dubai.platinumlist.net/new-years-eve/new-years-eve-parties", "party"),
    ("https://dubai.platinumlist.net/new-years-eve", "general"),
]

# Official UAE Central Bank fixed USD->AED peg
USD_TO_AED = 3.6725


def _extract_venue_from_cdn(card_html: str) -> str:
    """Extract venue hint from Platinumlist image CDN slug when present.

    Example: ..._2026_dec_31_mandarin_oriental_jumeira_dubai_109544-middle-...
    """
    m = re.search(r"_2026_dec_31_([a-z0-9_]+?)_\d{5,7}-", card_html, re.I)
    if not m:
        return ""
    raw = m.group(1).replace("_", " ").strip()
    if len(raw) < 3:
        return ""
    return clean_ws(raw).title()


def _format_price(raw_price: str) -> str:
    txt = clean_ws(raw_price)
    if not txt:
        return "See Platinumlist"
    if re.search(r"\bfree\b", txt, re.I):
        return "Free"
    m_aed = re.search(r"(?:AED\s*)?([\d,]+(?:\.\d+)?)\s*AED", txt, re.I) or re.search(
        r"AED\s*([\d,]+(?:\.\d+)?)", txt, re.I
    )
    if m_aed:
        val = round(float(m_aed.group(1).replace(",", "")))
        return f"From AED {val:,}"
    m_usd = re.search(r"([\d,]+(?:\.\d+)?)\s*USD|\$\s*([\d,]+(?:\.\d+)?)", txt, re.I)
    if m_usd:
        num = m_usd.group(1) or m_usd.group(2)
        usd_val = float(num.replace(",", ""))
        aed_val = round((usd_val * USD_TO_AED) / 5) * 5
        return f"From AED {aed_val:,}"
    return f"From {txt}"


def _is_dec_31(date_txt: str, card_html: str) -> bool:
    blob = ascii_fold(f"{date_txt}")
    if "31 dec" in blob or "dec 31" in blob or "31 december" in blob:
        return True
    if "_2026_dec_31_" in card_html.lower():
        return True
    return False


def scrape_platinumlist() -> ScraperResult:
    """Scrape live Dec 31 NYE 2026/27 concerts, galas & parties from dubai.platinumlist.net."""
    result = ScraperResult(
        source="dubai.platinumlist.net",
        url="https://dubai.platinumlist.net/new-years-eve",
    )

    seen_event_ids: set[str] = set()
    hub_ok = 0
    errors: list[str] = []

    for hub_url, hub_kind in PLATINUMLIST_HUBS:
        try:
            _, _, html = fetch_text(hub_url, timeout=25, retries=1, use_cookies=True)
            hub_ok += 1
        except Exception as exc:
            errors.append(f"{hub_kind}: {type(exc).__name__}")
            continue

        # Restrict parsing to main content after <h1> to skip header dropdown menus
        h1_idx = html.find("<h1")
        body = html[h1_idx:] if h1_idx != -1 else html

        # Split on grid event cards
        chunks = re.split(r'<div\s+class="event-grid-item"[^>]*>', body, flags=re.I)
        cards = chunks[1:] if len(chunks) > 1 else []
        result.scanned_count += len(cards)

        for card in cards:
            # Cap card window before next grid wrapper if needed
            title_m = re.search(
                r'<a[^>]+class="[^"]*event-grid-item__title[^"]*"[^>]+href="(https://dubai\.platinumlist\.net/event-tickets/(\d+)/[^"]+)"[^>]*>(.*?)</a>',
                card,
                flags=re.S | re.I,
            )
            if not title_m:
                continue

            ev_url = clean_ws(title_m.group(1))
            ev_id = title_m.group(2)
            raw_title = strip_html(title_m.group(3))
            if not raw_title or ev_id in seen_event_ids:
                continue

            date_m = re.search(
                r'<span[^>]+class="[^"]*\bdate\b[^"]*"[^>]*>(.*?)</span>',
                card,
                flags=re.S | re.I,
            )
            date_txt = strip_html(date_m.group(1)) if date_m else ""
            if not _is_dec_31(date_txt, card):
                continue

            seen_event_ids.add(ev_id)

            price_m = re.search(
                r'<span[^>]+class="[^"]*\bprice\b[^"]*"[^>]*>(.*?)</span>',
                card,
                flags=re.S | re.I,
            )
            price = _format_price(strip_html(price_m.group(1)) if price_m else "")

            accel_m = re.search(
                r'<div[^>]+class="[^"]*accelerator[^"]*"[^>]*>(.*?)</div>',
                card,
                flags=re.S | re.I,
            )
            accel = strip_html(accel_m.group(1)) if accel_m else ""

            venue_hint = _extract_venue_from_cdn(card)
            # Clean trailing " in Dubai" redundancy while keeping crisp headline
            clean_title = re.sub(r"\s+in\s+Dubai$", "", raw_title, flags=re.I).strip()
            if venue_hint and ascii_fold(venue_hint) not in ascii_fold(clean_title):
                # Strip redundant "Dubai" from venue hint if already clear
                v_disp = re.sub(r"\s+Dubai$", "", venue_hint, flags=re.I).strip()
                if v_disp and len(v_disp) >= 4:
                    display_title = f"{clean_title} ({v_disp})"
                else:
                    display_title = clean_title
            else:
                display_title = clean_title

            district = infer_district(display_title, venue_hint)
            cat_hint = "party" if hub_kind in ("party", "concert") else ""
            tab = infer_tab(display_title, f"{venue_hint} {hub_kind}", category_hint=cat_hint)
            if any(k in ascii_fold(display_title) for k in ("gala dinner", "dinner", "yacht", "dhow", "cruise")):
                tab = "galas"
            if any(k in ascii_fold(display_title) for k in ("concert", "dj", "party", "club", "bohemia", "ushuaia", "pacha")):
                if "gala dinner" not in ascii_fold(display_title):
                    tab = "nightlife"

            tags = infer_tags(tab, display_title, venue_hint, price=price)
            prefix = "nl-pl" if tab == "nightlife" else "gal-pl"
            item_id = f"{prefix}-{slugify(clean_title, max_len=42)}"

            note_tail = f" ({accel})." if accel else "."
            venue_phrase = f" at {venue_hint}" if venue_hint else " in Dubai"
            desc = (
                f"Live Platinumlist NYE 2026/27 ticketed event{venue_phrase}{note_tail} "
                "Verified via dubai.platinumlist.net."
            )

            result.candidates.append(
                {
                    "id": item_id,
                    "tab": tab,
                    "title": display_title,
                    "district": district,
                    "time": "Thu, Dec 31 Evening",
                    "price": price,
                    "status": "confirmed",
                    "tags": tags,
                    "desc": desc,
                    "url": ev_url,
                    "linkLabel": "Platinumlist",
                }
            )

    if hub_ok == 0:
        result.ok = False
        result.error = "; ".join(errors) or "All Platinumlist hubs unreachable"
    else:
        result.notes.append(
            f"dubai.platinumlist.net: scanned {result.scanned_count} cards across {hub_ok}/3 hubs, "
            f"{len(result.candidates)} Dec 31 NYE candidates"
        )
    return result
