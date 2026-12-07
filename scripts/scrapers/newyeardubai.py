"""Zero-dependency live scraper for https://newyeardubai.ae/."""

from __future__ import annotations

import concurrent.futures
import re
import urllib.parse
from typing import Any

from .common import (
    ScraperResult,
    clean_ws,
    fetch_text,
    infer_district,
    infer_tab,
    infer_tags,
    normalize_url,
    slugify,
    strip_html,
)

BASE_URL = "https://newyeardubai.ae/"


def _extract_attr(tag_html: str, attr: str) -> str:
    m = re.search(rf'\b{re.escape(attr)}=["\']([^"\']*)["\']', tag_html, re.I)
    return clean_ws(m.group(1)) if m else ""


def _parse_detail_page(url: str) -> dict[str, Any]:
    """Fetch a venue detail page on newyeardubai.ae to confirm 2026/27 pricing & status."""
    _, _, html = fetch_text(url, timeout=20, retries=1)
    text = strip_html(html)
    low = text.lower()

    confirmed_2027 = (
        "confirmed with the venue" in low
        or "as announced by the venue" in low
        or "published by the venue" in low
        or ("31 december 2026" in low and "last new year" not in low)
    )
    is_last_nye_only = "last new year" in low and not (
        "confirmed with the venue" in low or "as announced by the venue" in low
    )

    # Extract AED prices mentioned in the package section (prefer 3-5 digit realistic prices >= 99)
    aed_vals: list[int] = []
    for m in re.finditer(r"\bAED\s*([\d,]{2,6})\b", text, re.I):
        val = int(m.group(1).replace(",", ""))
        if 95 <= val <= 150000:
            aed_vals.append(val)

    price_str = ""
    if aed_vals:
        lo = min(aed_vals)
        price_str = f"From AED {lo:,}"

    # Extract package/confirmation note
    confirm_note = ""
    if "confirmed with the venue" in low:
        confirm_note = "(Confirmed with the venue)."
    elif "as announced by the venue" in low:
        confirm_note = "(as announced by the venue)."
    else:
        confirm_note = "(2026/27 NYE listing)."

    return {
        "confirmed_2027": confirmed_2027 and not is_last_nye_only,
        "price": price_str,
        "confirm_note": confirm_note,
        "text_snippet": text[:1200],
    }


def scrape_newyeardubai(existing_urls: set[str] | None = None) -> ScraperResult:
    """Scrape confirmed 2026/27 NYE venues from newyeardubai.ae."""
    result = ScraperResult(source="newyeardubai.ae", url=BASE_URL)
    existing_urls = existing_urls or set()

    try:
        _, _, page_html = fetch_text(BASE_URL, timeout=25)
    except Exception as exc:
        result.ok = False
        result.error = f"{type(exc).__name__}: {exc}"
        return result

    cards = re.findall(
        r'<article\b[^>]*class=["\'][^"\']*tcard[^"\']*["\'][^>]*>(.*?)</article>',
        page_html,
        flags=re.S | re.I,
    )
    result.scanned_count = len(cards)

    parsed_cards: list[dict[str, Any]] = []
    seen_slugs: set[str] = set()

    for card_html in cards:
        # Skip explicitly unconfirmed 2025/26 baseline cards
        if re.search(r"last\s+new\s+year", card_html, re.I):
            continue

        anchor_m = re.search(r'<a\b[^>]*class=["\'][^"\']*tile[^"\']*["\'][^>]*>', card_html, re.I)
        if not anchor_m:
            continue
        anchor_tag = anchor_m.group(0)
        href = _extract_attr(anchor_tag, "href")
        if not href or not href.startswith("/venues/"):
            continue

        slug = href.rstrip("/").split("/")[-1]
        if not slug or slug in seen_slugs:
            continue
        seen_slugs.add(slug)

        full_url = urllib.parse.urljoin(BASE_URL, href)
        data_name = _extract_attr(anchor_tag, "data-name")
        data_area = _extract_attr(anchor_tag, "data-area")
        data_price = _extract_attr(anchor_tag, "data-price")
        data_pertable = _extract_attr(anchor_tag, "data-pertable")
        data_family = _extract_attr(anchor_tag, "data-family")

        # Label & location subtitle
        tlabel_m = re.search(r'<span[^>]*class=["\']tlabel["\'][^>]*>(.*?)</span>', card_html, re.S | re.I)
        label = strip_html(tlabel_m.group(1)) if tlabel_m else data_name

        where_m = re.search(
            r'<span[^>]*class=["\'](?:tile-where|tile-meta)["\'][^>]*>(.*?)</span>',
            card_html,
            re.S | re.I,
        )
        where = strip_html(where_m.group(1)) if where_m else ""

        # Build clean title matching existing listings.json conventions
        title = label or data_name
        if where and "·" in where:
            hotel_part = clean_ws(re.sub(r"\([^)]*\)", "", where.split("·")[0]))
            # Only append parenthetical hotel if it looks like a hotel/venue location and not cuisine
            cuisine_words = ("restaurant", "steakhouse", "meatery", "italian", "japanese", "turkish", "french", "greek", "asian", "mediterranean", "seafood")
            if (
                hotel_part
                and hotel_part.lower() not in title.lower()
                and not any(w in hotel_part.lower() for w in cuisine_words)
            ):
                title = f"{title} ({hotel_part})"

        # Determine initial price from card data attributes or visible price span
        price = ""
        if data_price and data_price.isdigit() and int(data_price) > 0:
            pnum = int(data_price)
            if data_pertable == "1":
                price = f"From AED {pnum:,} per table"
            else:
                price = f"From AED {pnum:,}"
        else:
            p_m = re.search(r'<span[^>]*class=["\'](?:tile-price|pprice)["\'][^>]*>(.*?)</span>', card_html, re.S | re.I)
            if p_m:
                ptxt = strip_html(p_m.group(1))
                aed_m = re.search(r"AED\s*[\d,]+", ptxt, re.I)
                if aed_m:
                    price = f"From {aed_m.group(0).upper()}"

        parsed_cards.append(
            {
                "slug": slug,
                "url": full_url,
                "title": clean_ws(title),
                "area": data_area,
                "where": where,
                "price": price,
                "family": True if data_family == "1" else (False if data_family == "0" else None),
                "needs_detail": (not price) or (normalize_url(full_url) not in existing_urls),
            }
        )

    # Fetch detail pages concurrently only for candidates needing price/2026-27 verification
    to_enrich = [c for c in parsed_cards if c["needs_detail"]]
    detail_map: dict[str, dict[str, Any]] = {}
    if to_enrich:
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            futs = {pool.submit(_parse_detail_page, c["url"]): c["slug"] for c in to_enrich}
            for fut in concurrent.futures.as_completed(futs):
                slug = futs[fut]
                try:
                    detail_map[slug] = fut.result()
                except Exception:
                    continue

    for c in parsed_cards:
        detail = detail_map.get(c["slug"])
        if detail is not None:
            if not detail["confirmed_2027"]:
                continue
            if not c["price"] and detail["price"]:
                c["price"] = detail["price"]
            confirm_note = detail["confirm_note"]
        else:
            confirm_note = "(Confirmed with the venue)."

        price = c["price"] or "See venue packages"
        district = c["area"] or infer_district(c["title"], c["where"])
        tab = infer_tab(c["title"], c["where"])
        prefix = "nl-nyd" if tab == "nightlife" else "gal-nyd"
        item_id = f"{prefix}-{slugify(c['slug'], max_len=45)}"
        desc = f"NYE 2026/27 celebration at {c['title']}. {confirm_note}"
        tags = infer_tags(tab, c["title"], c["where"], family_flag=c["family"], price=price)

        result.candidates.append(
            {
                "id": item_id,
                "tab": tab,
                "title": c["title"],
                "district": district,
                "time": "Thu, Dec 31 Evening",
                "price": price,
                "status": "confirmed",
                "tags": tags,
                "desc": desc,
                "url": c["url"],
                "linkLabel": "NewYearDubai.ae",
            }
        )

    result.notes.append(
        f"newyeardubai.ae: scanned {result.scanned_count} cards, {len(result.candidates)} confirmed 2026/27 candidates"
    )
    return result
