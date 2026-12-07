"""Zero-dependency live NYE 2026/27 alert monitors for rta.ae and mediaoffice.ae."""

from __future__ import annotations

import json
import re
import urllib.parse
from typing import Any

from .common import (
    ScraperResult,
    ascii_fold,
    clean_ws,
    fetch_text,
    format_gst_stamp,
    post_json,
    slugify,
    strip_html,
)

RTA_NEWS_URL = "https://www.rta.ae/wps/portal/rta/ae/home/news-and-media/all-news"
RTA_ORIGIN = "https://www.rta.ae"

MO_NEWS_PAGE_URL = "https://mediaoffice.ae/en/news"
MO_HOME_URL = "https://mediaoffice.ae/en"
MO_API_URL = "https://mediaoffice.ae/api/feature/news/list"
MO_DEFAULT_SOURCE_ID = "{359D464C-9043-4B0A-8784-F63812DE41BD}"
MO_ORIGIN = "https://mediaoffice.ae"

# Strict NYE 2026/27 signal patterns
_NYE_STRONG_RE = re.compile(
    r"\b(?:new\s+year'?s?\s+eve|new\s+year\s+2027|nye\s+202[67]|"
    r"31\s+december\s+2026|december\s+31,?\s+2026|dec\s+31\b|welcome\s+2027|countdown\s+to\s+2027)\b",
    re.I,
)
_NYE_CONTEXT_RE = re.compile(
    r"\b(?:road|closure|closures|traffic|metro|tram|bus|shuttle|parking|taxi|"
    r"marine|abra|ferry|monorail|transport|fireworks|burj\s+khalifa|downtown|"
    r"emaar|public\s+viewing|celebration|celebrations|plan|timings|hours|operating|crowd|security)\b",
    re.I,
)
_PRIOR_YEAR_RE = re.compile(r"\b(?:2024|2025|2025/26|2024/25)\b")
_FIREWORKS_ONLY_RE = re.compile(r"\b(?:fireworks|laser|drone\s+show|viewing\s+areas?)\b", re.I)
_TRANSIT_RE = re.compile(r"\b(?:road|closure|traffic|metro|tram|bus|shuttle|parking|taxi|marine|transport|rta)\b", re.I)


def _is_relevant_nye_2027_alert(title: str, summary: str, date_str: str = "") -> bool:
    """Return True if an official RTA or Media Office article is a 2026/27 NYE alert."""
    blob = ascii_fold(f"{title} {summary}")
    if not _NYE_STRONG_RE.search(blob):
        return False
    if not _NYE_CONTEXT_RE.search(blob):
        return False
    # Exclude older archived years if clearly dated prior to Nov 2026
    if date_str:
        if re.search(r"\b202[0-5]\b", date_str):
            return False
    elif _PRIOR_YEAR_RE.search(blob) and "2026" not in blob and "2027" not in blob:
        return False
    return True


def _classify_alert_tab(title: str, summary: str) -> str:
    blob = ascii_fold(f"{title} {summary}")
    if _TRANSIT_RE.search(blob):
        return "transit"
    if _FIREWORKS_ONLY_RE.search(blob):
        return "fireworks"
    return "transit"


def _build_alert_item(
    *,
    prefix: str,
    source_label: str,
    title: str,
    summary: str,
    url: str,
    date_str: str,
) -> dict[str, Any]:
    tab = _classify_alert_tab(title, summary)
    slug = slugify(title, max_len=44)
    item_id = f"{prefix}-{slug}"
    desc = clean_ws(summary) or f"Official {source_label} New Year's Eve 2026/27 announcement: {title}."
    if len(desc) > 260:
        desc = desc[:257].rstrip() + "..."

    stamp = format_gst_stamp()
    date_note = f"Published {date_str}" if date_str else f"Detected {stamp}"

    return {
        "id": item_id,
        "tab": tab,
        "title": clean_ws(title),
        "district": f"{source_label} Official Alert",
        "time": date_note,
        "price": "Official Advisory",
        "status": "confirmed",
        "tags": ["family", "free"],
        "desc": desc,
        "url": url,
        "linkLabel": source_label,
        "morningNote": f"Live alert ({stamp}): {source_label} — {clean_ws(title)[:110]}",
    }


def monitor_rta() -> ScraperResult:
    """Monitor rta.ae official newsroom for 2026/27 NYE traffic, road closure, and Metro alerts."""
    result = ScraperResult(source="rta.ae", url=RTA_NEWS_URL)

    try:
        _, _, html = fetch_text(RTA_NEWS_URL, timeout=25)
    except Exception as exc:
        result.ok = False
        result.error = f"{type(exc).__name__}: {exc}"
        return result

    # Split news cards: <div class="col-md-4 col-sm-4 news-1"> ...
    chunks = re.split(r'<div\s+class="[^"]*\bnews-1\b[^"]*"[^>]*>', html, flags=re.I)
    cards = chunks[1:] if len(chunks) > 1 else []
    result.scanned_count = len(cards)

    latest_date = ""
    seen_urls: set[str] = set()

    for card in cards:
        href_m = re.search(r'href="([^"]*NewsDetails/[^"]+)"', card, re.I)
        if not href_m:
            continue
        full_url = urllib.parse.urljoin(RTA_ORIGIN, clean_ws(href_m.group(1)))
        if full_url in seen_urls:
            continue
        seen_urls.add(full_url)

        # Title from anchor title attribute or heading
        title = ""
        t_m = re.search(r'title="Click here to read about\s+([^"]+)"', card, re.I)
        if t_m:
            title = clean_ws(t_m.group(1))
        if not title:
            h_m = re.search(r"<h[2-5][^>]*>(.*?)</h[2-5]>", card, re.S | re.I)
            if h_m:
                title = strip_html(h_m.group(1))

        # Date <p class="born">06/12/2026</p>
        d_m = re.search(r'<p\s+class="born"[^>]*>(.*?)</p>', card, re.S | re.I)
        date_str = strip_html(d_m.group(1)) if d_m else ""
        if date_str and not latest_date:
            latest_date = date_str

        # Summary paragraph (exclude date paragraph)
        summary = ""
        for p_m in re.finditer(r"<p(?![^>]*born)[^>]*>(.*?)</p>", card, re.S | re.I):
            pt = strip_html(p_m.group(1))
            if len(pt) >= 25:
                summary = pt
                break

        if not title:
            continue

        if _is_relevant_nye_2027_alert(title, summary, date_str):
            result.candidates.append(
                _build_alert_item(
                    prefix="tr-rta",
                    source_label="RTA Official",
                    title=title,
                    summary=summary,
                    url=full_url,
                    date_str=date_str,
                )
            )

    result.notes.append(
        f"rta.ae: scanned {result.scanned_count} newsroom items (latest: {latest_date or 'n/a'}), "
        f"{len(result.candidates)} NYE 2026/27 alerts matched"
    )
    return result


def _discover_mediaoffice_source_id() -> str:
    try:
        _, _, html = fetch_text(MO_NEWS_PAGE_URL, timeout=20, retries=1)
        m = re.search(r'value="(\{[0-9A-Fa-f-]+\})"\s+id="NewsWidgetSource"', html)
        if m:
            return m.group(1)
        m2 = re.search(r'id="NewsWidgetSource"[^>]*value="(\{[0-9A-Fa-f-]+\})"', html)
        if m2:
            return m2.group(1)
    except Exception:
        pass
    return MO_DEFAULT_SOURCE_ID


def _parse_mo_link_meta(detail_link: str) -> tuple[str, str]:
    """Derive human-readable title and date from Media Office DetailPageLink paths.

    Example path:
      /en/news/2026/december/06-12/uae-president-attends-formula-1-...
    """
    path = urllib.parse.urlsplit(detail_link).path.strip("/")
    parts = [p for p in path.split("/") if p]
    date_str = ""
    if len(parts) >= 5 and re.fullmatch(r"\d{4}", parts[2]) and re.fullmatch(r"\d{2}-\d{2}", parts[4]):
        dd, mm = parts[4].split("-")
        date_str = f"{dd}/{mm}/{parts[2]}"
    slug = parts[-1] if parts else ""
    title = clean_ws(slug.replace("-", " ")).title()
    return title, date_str


def _enrich_mo_article(url: str, fallback_title: str, fallback_summary: str) -> tuple[str, str]:
    """Fetch full Media Office article HTML for matched NYE alerts to get exact headline & summary."""
    try:
        _, _, html = fetch_text(url, timeout=20, retries=1)
        h1_m = re.search(r"<h1[^>]*>(.*?)</h1>", html, re.S | re.I)
        title = strip_html(h1_m.group(1)) if h1_m else fallback_title
        if not title or len(title) < 10:
            t_m = re.search(r"<title[^>]*>(.*?)</title>", html, re.S | re.I)
            title = strip_html(t_m.group(1)) if t_m else fallback_title
        meta_m = re.search(
            r'<meta[^>]+(?:name=["\']description["\']|property=["\']og:description["\'])[^>]+content=["\']([^"\']+)["\']',
            html,
            re.I,
        )
        summary = clean_ws(meta_m.group(1)) if meta_m else fallback_summary
        return title or fallback_title, summary or fallback_summary
    except Exception:
        return fallback_title, fallback_summary


def monitor_mediaoffice() -> ScraperResult:
    """Monitor mediaoffice.ae (Dubai Media Office) for official 2026/27 NYE alerts."""
    result = ScraperResult(source="mediaoffice.ae", url=MO_NEWS_PAGE_URL)
    source_id = _discover_mediaoffice_source_id()

    articles: list[dict[str, str]] = []
    api_ok = False

    # Query latest 2 pages (44 press releases) from GDMO live Sitecore JSON endpoint
    for page_no in (1, 2):
        payload = {
            "sourceID": source_id,
            "pageNo": page_no,
            "pageSize": 22,
            "culture": "en",
            "itemID": "",
            "SubCategory": "all",
            "newsDate": "",
            "newsKeyword": "",
        }
        try:
            status, raw = post_json(MO_API_URL, payload, timeout=25, retries=1)
            if status != 200:
                continue
            parsed = json.loads(raw)
            if isinstance(parsed, str):
                if parsed == "empty":
                    continue
                parsed = json.loads(parsed)
            items = parsed.get("Items") or []
            if items:
                api_ok = True
            for it in items:
                link = clean_ws(it.get("DetailPageLink") or "")
                if not link:
                    continue
                slug_title, slug_date = _parse_mo_link_meta(link)
                title = clean_ws(it.get("NewsTitle") or "") or slug_title
                date_str = clean_ws(it.get("Date") or "") or slug_date
                intro = strip_html(it.get("IntroText") or it.get("FullText") or "")
                if title:
                    articles.append(
                        {
                            "title": title,
                            "url": urllib.parse.urljoin(MO_ORIGIN, link),
                            "date": date_str,
                            "summary": intro,
                        }
                    )
        except Exception as exc:
            result.notes.append(f"mediaoffice.ae API page {page_no} warning: {exc}")

    # Fallback: parse server-rendered news links from https://mediaoffice.ae/en
    if not api_ok:
        try:
            _, _, home_html = fetch_text(MO_HOME_URL, timeout=20, retries=1)
            for m in re.finditer(
                r'<a[^>]+href="(/en/news/2026/[^"]+)"[^>]*>(.*?)</a>',
                home_html,
                flags=re.S | re.I,
            ):
                link_path = clean_ws(m.group(1))
                slug_title, slug_date = _parse_mo_link_meta(link_path)
                title = strip_html(m.group(2)) or slug_title
                if len(title) >= 12:
                    articles.append(
                        {
                            "title": title,
                            "url": urllib.parse.urljoin(MO_ORIGIN, link_path),
                            "date": slug_date or "2026",
                            "summary": "",
                        }
                    )
        except Exception as exc:
            result.ok = False
            result.error = f"{type(exc).__name__}: {exc}"
            return result

    # Deduplicate scanned articles by URL
    seen: set[str] = set()
    unique_articles: list[dict[str, str]] = []
    for art in articles:
        if art["url"] not in seen:
            seen.add(art["url"])
            unique_articles.append(art)

    result.scanned_count = len(unique_articles)
    latest_date = unique_articles[0]["date"] if unique_articles else ""

    for art in unique_articles:
        if _is_relevant_nye_2027_alert(art["title"], art["summary"], art["date"]):
            exact_title, exact_summary = _enrich_mo_article(
                art["url"], art["title"], art["summary"]
            )
            result.candidates.append(
                _build_alert_item(
                    prefix="tr-gdmo",
                    source_label="Dubai Media Office",
                    title=exact_title,
                    summary=exact_summary,
                    url=art["url"],
                    date_str=art["date"],
                )
            )

    result.notes.append(
        f"mediaoffice.ae: scanned {result.scanned_count} releases (latest: {latest_date or 'n/a'}), "
        f"{len(result.candidates)} NYE 2026/27 alerts matched"
    )
    return result


PALM_MONORAIL_URL = "https://www.palmmonorail.com/train-times"


def monitor_palm_monorail(existing_by_id: dict[str, dict[str, Any]] | None = None) -> ScraperResult:
    """Monitor palmmonorail.com/train-times for official Dec 31, 2026 extended NYE hours."""
    result = ScraperResult(source="palmmonorail.com", url=PALM_MONORAIL_URL)
    existing_by_id = existing_by_id or {}

    try:
        _, _, html = fetch_text(PALM_MONORAIL_URL, timeout=20, retries=1)
    except Exception as exc:
        result.ok = False
        result.error = f"{type(exc).__name__}: {exc}"
        return result

    result.scanned_count = 1
    text = strip_html(html)
    low = ascii_fold(text)
    stamp = format_gst_stamp()

    has_nye_notice = bool(
        re.search(r"\b(?:new\s+year'?s?\s+eve|31\s+dec|december\s+31|nye\s+202[67])\b", low)
    )
    if has_nye_notice:
        m = re.search(
            r".{0,80}(?:new\s+year'?s?\s+eve|31\s+dec|december\s+31|nye\s+202[67]).{0,160}",
            text,
            flags=re.I,
        )
        snippet = clean_ws(m.group(0)) if m else "Extended Palm Monorail NYE operating hours published."
        existing = existing_by_id.get("tr-palm-jbr")
        if existing and existing.get("status") == "pending":
            updated = dict(existing)
            updated["status"] = "confirmed"
            updated["morningNote"] = f"Palm Monorail NYE hours published ({stamp}): {snippet[:140]}"
            updated["_force_update_reason"] = "Palm Monorail NYE schedule published"
            result.candidates.append(updated)
        elif not existing:
            result.candidates.append(
                _build_alert_item(
                    prefix="tr-palm",
                    source_label="Palm Monorail",
                    title="Palm Monorail Extended NYE 2026/27 Schedule",
                    summary=snippet,
                    url=PALM_MONORAIL_URL,
                    date_str="Dec 2026",
                )
            )

    result.notes.append(
        f"palmmonorail.com: checked live train schedule, NYE notice={'YES' if has_nye_notice else 'not yet published'}"
    )
    return result
