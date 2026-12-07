"""Zero-dependency live scraper for https://festive.fivehotelsandresorts.com/."""

from __future__ import annotations

import concurrent.futures
import re
from typing import Any

from .common import (
    ScraperResult,
    ascii_fold,
    clean_ws,
    fetch_json,
    fetch_text,
    infer_tab,
    infer_tags,
    normalize_url,
    slugify,
    strip_html,
)

BASE_URL = "https://festive.fivehotelsandresorts.com/"
WP_JSON_URL = "https://festive.fivehotelsandresorts.com/wp-json/wp/v2/experience-five?per_page=100"

HOTEL_MAP: dict[str, tuple[str, str]] = {
    "five-luxe": ("FIVE JBR", "JBR"),
    "five-palm": ("FIVE Palm", "Palm Jumeirah"),
    "five-jvc": ("FIVE JVC", "JVC"),
}


def _is_nye_event(title: str, slug: str, desc: str = "") -> bool:
    """Keep Dec 31 New Year's Eve events; exclude Christmas and Jan 1 New Year's Day."""
    blob = ascii_fold(f"{title} {slug}")
    if "new year's day" in blob or "new years day" in blob or "new-years-day" in blob:
        return False
    if "christmas" in blob or "santa" in blob or "boxing day" in blob:
        return False
    return bool(
        re.search(r"\b(?:new\s+year'?s?\s+eve|nye)\b", blob)
        or "new-years-eve" in blob
        or "-nye-" in blob
        or blob.endswith("-nye")
    )


def _infer_five_hotel(hotel_attr: str, text_blob: str) -> tuple[str, str]:
    if hotel_attr in HOTEL_MAP:
        return HOTEL_MAP[hotel_attr]
    low = ascii_fold(text_blob)
    if any(k in low for k in ("five luxe", "playa pacha", "ronin", "paradiso", "tete-a-tete", "tete a tete", "cielo", "goose island jbr")):
        return "FIVE JBR", "JBR"
    if any(k in low for k in ("five jvc", "jvc", "soul st", "toyroom", "trattoria by cinque", "cinque trattoria", "goose island jvc")):
        return "FIVE JVC", "JVC"
    if any(k in low for k in ("five palm", "penthouse", "bohemia", "maiden shanghai", "bling", "cinque", "numa", "beach by five", "praia")):
        return "FIVE Palm", "Palm Jumeirah"
    return "FIVE Hotels", "Palm Jumeirah"


def _extract_venue_name(raw_title: str) -> str:
    """Extract clean venue name from FIVE titles like 'RONIN | NEW YEAR'S EVE'."""
    t = clean_ws(raw_title)
    if "|" in t:
        parts = [clean_ws(p) for p in t.split("|") if clean_ws(p)]
        # Keep the venue segment (usually first, unless it's 'THE SHOW | NEW YEAR'S EVE AT THE PENTHOUSE')
        first = parts[0]
        if ascii_fold(first) in ("the show", "new year's eve", "nye"):
            return t
        return first
    return t


def _fetch_five_detail(url: str) -> dict[str, str]:
    """Fetch a FIVE experience detail page to extract AED pricing and clean description."""
    _, _, html = fetch_text(url, timeout=20, retries=1)
    text = strip_html(html)

    # Find AED amounts (realistic NYE package range 150..50000)
    vals: list[int] = []
    for m in re.finditer(r"\bAED\s*([\d,]{3,6})\b", text, re.I):
        v = int(m.group(1).replace(",", ""))
        if 150 <= v <= 50000:
            vals.append(v)

    price = ""
    if vals:
        lo, hi = min(vals), max(vals)
        if hi > lo:
            price = f"AED {lo:,} – {hi:,}"
        else:
            price = f"From AED {lo:,}"

    # Extract meta description or first substantial paragraph
    desc = ""
    meta_m = re.search(
        r'<meta[^>]+(?:name=["\']description["\']|property=["\']og:description["\'])[^>]+content=["\']([^"\']+)["\']',
        html,
        re.I,
    )
    if meta_m:
        desc = clean_ws(meta_m.group(1))
    if len(desc) < 40:
        paras = re.findall(r"<p[^>]*>(.*?)</p>", html, re.S | re.I)
        for p in paras:
            pt = strip_html(p)
            if len(pt) >= 60 and "cookie" not in pt.lower():
                desc = pt
                break
    if len(desc) > 240:
        desc = desc[:237].rstrip() + "..."

    # Detect time if explicitly stated
    time_m = re.search(
        r"\b(\d{1,2}(?::\d{2})?\s*(?:AM|PM)\s*(?:[-–]|to)\s*(?:\d{1,2}(?::\d{2})?\s*(?:AM|PM)|late|midnight))\b",
        text,
        re.I,
    )
    event_time = clean_ws(time_m.group(1)) if time_m else "Thu, Dec 31 Evening"

    return {
        "price": price,
        "desc": desc,
        "time": event_time,
        "full_text": text[:2000],
    }


def scrape_five_festive(existing_urls: set[str] | None = None) -> ScraperResult:
    """Scrape live NYE 2026/27 events from festive.fivehotelsandresorts.com."""
    result = ScraperResult(source="festive.fivehotelsandresorts.com", url=BASE_URL)
    existing_urls = existing_urls or set()

    # 1. Fetch homepage HTML to map URLs -> data-hotel and Dec 31 cards
    hotel_by_url: dict[str, str] = {}
    desc_by_url: dict[str, str] = {}
    try:
        _, _, home_html = fetch_text(BASE_URL, timeout=25)
        slides = re.findall(
            r'<div\s+class="swiper-slide[^"]*"([^>]*)>(.*?)<!--\s*\.card\s*-->\s*</div>',
            home_html,
            flags=re.S | re.I,
        )
        for attrs, body in slides:
            h_m = re.search(r'data-hotel=["\']([^"\']+)["\']', attrs, re.I)
            hotel_attr = h_m.group(1).strip() if h_m else ""
            urls = re.findall(r'href=["\'](https?://[^"\']+)["\']', body, re.I)
            d_m = re.search(r'<div\s+class="description"[^>]*>(.*?)</div>', body, re.S | re.I)
            card_desc = strip_html(d_m.group(1)) if d_m else ""
            for u in urls:
                nu = normalize_url(u)
                if hotel_attr:
                    hotel_by_url[nu] = hotel_attr
                if card_desc and nu not in desc_by_url:
                    desc_by_url[nu] = card_desc
    except Exception as exc:
        result.notes.append(f"FIVE homepage fallback warning: {exc}")

    # 2. Fetch structured WordPress REST API for all experience-five posts
    try:
        wp_posts = fetch_json(WP_JSON_URL, timeout=25)
        if not isinstance(wp_posts, list):
            raise ValueError("Unexpected WP-JSON response type")
    except Exception as exc:
        result.ok = False
        result.error = f"{type(exc).__name__}: {exc}"
        return result

    result.scanned_count = len(wp_posts)

    nye_posts: list[dict[str, Any]] = []
    for post in wp_posts:
        if post.get("status") != "publish":
            continue
        raw_title = clean_ws(post.get("title", {}).get("rendered", ""))
        link = clean_ws(post.get("link", ""))
        slug = clean_ws(post.get("slug", ""))
        if not raw_title or not link:
            continue
        if not _is_nye_event(raw_title, slug):
            continue
        nye_posts.append({"title": raw_title, "link": link, "slug": slug})

    # Fetch detail pages concurrently for pricing & full descriptions
    details: dict[str, dict[str, str]] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        futs = {pool.submit(_fetch_five_detail, p["link"]): p["link"] for p in nye_posts}
        for fut in concurrent.futures.as_completed(futs):
            link = futs[fut]
            try:
                details[link] = fut.result()
            except Exception:
                continue

    for p in nye_posts:
        link = p["link"]
        nurl = normalize_url(link)
        det = details.get(link, {})
        hotel_attr = hotel_by_url.get(nurl, "")
        hotel_label, district = _infer_five_hotel(
            hotel_attr, f"{p['title']} {p['slug']} {det.get('full_text', '')}"
        )

        venue = _extract_venue_name(p["title"])
        if hotel_label.lower() not in venue.lower():
            title = f"{venue} ({hotel_label})"
        else:
            title = venue

        desc = desc_by_url.get(nurl) or det.get("desc") or f"New Year's Eve 2026/27 celebration at {title}."
        if len(desc) > 240:
            desc = desc[:237].rstrip() + "..."

        price = det.get("price") or "See FIVE Festive packages"
        event_time = det.get("time") or "Thu, Dec 31 Evening"
        tab = infer_tab(p["title"], desc)
        prefix = "nl-five" if tab == "nightlife" else "gal-five"
        item_id = f"{prefix}-{slugify(venue, max_len=40)}"
        tags = infer_tags(tab, p["title"], desc, price=price)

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
                "url": link,
                "linkLabel": "FIVE Festive",
            }
        )

    result.notes.append(
        f"festive.fivehotelsandresorts.com: scanned {result.scanned_count} experiences, {len(result.candidates)} NYE Dec 31 candidates"
    )
    return result
