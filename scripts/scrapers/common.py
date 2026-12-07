"""Shared zero-dependency HTTP, HTML, normalization, and deduplication utilities."""

from __future__ import annotations

import datetime as dt
import gzip
import html
import http.cookiejar
import json
import re
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import zlib
from dataclasses import dataclass, field
from typing import Any

USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

GST_TZ = dt.timezone(dt.timedelta(hours=4), name="GST")

DEFAULT_HEADERS = {
    "User-Agent": USER_AGENT,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7",
    "Accept-Language": "en-US,en;q=0.9",
    "Accept-Encoding": "gzip, deflate",
}


def now_gst() -> dt.datetime:
    """Return the current timestamp in Gulf Standard Time (UTC+4)."""
    return dt.datetime.now(GST_TZ)


def format_gst_stamp(ts: dt.datetime | None = None) -> str:
    """Format timestamp like '7 Dec 07:00 GST'."""
    t = ts or now_gst()
    return f"{t.day} {t.strftime('%b %H:%M')} GST"


def _decompress(raw: bytes, encoding: str | None) -> bytes:
    enc = (encoding or "").lower().strip()
    if enc == "gzip":
        try:
            return gzip.decompress(raw)
        except OSError:
            return raw
    if enc == "deflate":
        try:
            return zlib.decompress(raw)
        except zlib.error:
            try:
                return zlib.decompress(raw, -zlib.MAX_WBITS)
            except zlib.error:
                return raw
    return raw


def fetch_text(
    url: str,
    *,
    headers: dict[str, str] | None = None,
    timeout: int = 25,
    retries: int = 2,
    use_cookies: bool = False,
) -> tuple[int, str, str]:
    """Fetch a URL and return (status_code, final_url, decoded_text)."""
    req_headers = dict(DEFAULT_HEADERS)
    if headers:
        req_headers.update(headers)

    opener = (
        urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar())
        )
        if use_cookies
        else None
    )

    last_err: Exception | None = None
    for attempt in range(retries + 1):
        req = urllib.request.Request(url, headers=req_headers, method="GET")
        try:
            resp_ctx = opener.open(req, timeout=timeout) if opener else urllib.request.urlopen(req, timeout=timeout)
            with resp_ctx as resp:
                raw = _decompress(resp.read(), resp.headers.get("Content-Encoding"))
                charset = resp.headers.get_content_charset() or "utf-8"
                text = raw.decode(charset, errors="replace")
                return resp.status, resp.geturl(), text
        except urllib.error.HTTPError as exc:
            last_err = exc
            if exc.code in (429, 500, 502, 503, 504) and attempt < retries:
                time.sleep(1.5 * (attempt + 1))
                continue
            raise
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            last_err = exc
            if attempt < retries:
                time.sleep(1.5 * (attempt + 1))
                continue
            raise
    raise RuntimeError(f"Failed to fetch {url}: {last_err}")


def fetch_json(
    url: str,
    *,
    headers: dict[str, str] | None = None,
    timeout: int = 25,
    retries: int = 2,
) -> Any:
    """Fetch JSON via HTTP GET."""
    merged = {"Accept": "application/json, */*"}
    if headers:
        merged.update(headers)
    _, _, text = fetch_text(url, headers=merged, timeout=timeout, retries=retries)
    return json.loads(text)


def post_json(
    url: str,
    payload: Any,
    *,
    headers: dict[str, str] | None = None,
    timeout: int = 30,
    retries: int = 1,
) -> tuple[int, str]:
    """POST JSON payload and return (status_code, response_text)."""
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req_headers = {
        "User-Agent": USER_AGENT,
        "Accept": "application/json, */*",
        "Accept-Encoding": "gzip, deflate",
        "Content-Type": "application/json; charset=utf-8",
    }
    if headers:
        req_headers.update(headers)

    last_err: Exception | None = None
    for attempt in range(retries + 1):
        req = urllib.request.Request(url, data=body, headers=req_headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = _decompress(resp.read(), resp.headers.get("Content-Encoding"))
                return resp.status, raw.decode("utf-8", errors="replace")
        except urllib.error.HTTPError as exc:
            raw = _decompress(exc.read(), exc.headers.get("Content-Encoding"))
            err_body = raw.decode("utf-8", errors="replace")
            if exc.code in (429, 500, 502, 503, 504) and attempt < retries:
                time.sleep(2.0 * (attempt + 1))
                continue
            return exc.code, err_body
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            last_err = exc
            if attempt < retries:
                time.sleep(2.0 * (attempt + 1))
                continue
            raise
    raise RuntimeError(f"Failed to POST {url}: {last_err}")


def clean_ws(text: str) -> str:
    """Unescape HTML entities, strip zero-width/control chars, collapse whitespace."""
    if not text:
        return ""
    s = html.unescape(text)
    s = re.sub(r"[\u200b-\u200f\u202a-\u202e\ufeff\xa0]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def strip_html(fragment: str) -> str:
    """Remove scripts, styles, and HTML tags, returning clean plain text."""
    if not fragment:
        return ""
    s = re.sub(r"<script\b[^>]*>.*?</script>", " ", fragment, flags=re.S | re.I)
    s = re.sub(r"<style\b[^>]*>.*?</style>", " ", s, flags=re.S | re.I)
    s = re.sub(r"<[^>]+>", " ", s)
    return clean_ws(s)


def ascii_fold(text: str) -> str:
    """Fold Unicode accents and punctuation to ASCII lowercase."""
    if not text:
        return ""
    # Handle Turkish dotless i / special characters cleanly
    s = text.replace("ı", "i").replace("İ", "i").replace("’", "'").replace("‘", "'")
    s = unicodedata.normalize("NFKD", s)
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    return s.lower()


def slugify(text: str, max_len: int = 48) -> str:
    """Create a URL/ID-safe ASCII slug."""
    s = ascii_fold(text)
    s = re.sub(r"&", " ", s)
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    if len(s) > max_len:
        s = s[:max_len].rstrip("-")
    return s


def normalize_url(url: str) -> str:
    """Normalize URL for deduplication (ignore scheme, www., trailing slash, query)."""
    if not url:
        return ""
    parsed = urllib.parse.urlsplit(url.strip())
    host = (parsed.netloc or "").lower()
    if host.startswith("www."):
        host = host[4:]
    path = re.sub(r"/+", "/", parsed.path or "/").rstrip("/")
    return f"{host}{path}"


_STOP_WORDS = {
    "the", "at", "in", "of", "by", "and", "for", "to", "a", "an",
    "dubai", "uae", "new", "year", "years", "eve", "nye", "2026", "2027",
    "gala", "dinner", "party", "celebration", "brunch", "buffet", "edition",
    "special", "festive", "restaurant", "bar", "lounge", "kitchen", "club",
    "hotel", "resort", "resorts", "hotels", "towers", "tower", "suites",
    "beach", "rooftop", "terrace", "presents", "experience",
}


def canonical_tokens(text: str) -> set[str]:
    """Extract distinctive alphanumeric tokens for venue/entity matching."""
    folded = ascii_fold(text)
    tokens = re.findall(r"[a-z0-9]+", folded)
    return {t for t in tokens if len(t) >= 2 and t not in _STOP_WORDS}


def normalize_venue_core(title: str) -> str:
    """Normalize a venue title to its core identity string."""
    s = ascii_fold(title)
    # Remove leading "new year's eve at ..." prefixes
    s = re.sub(r"^(?:new\s+year'?s?\s+eve|nye)\s+(?:at|in|by|with|gala\s+at)\s+", "", s)
    # Drop parenthetical hotel/location suffix for core venue name
    core = re.sub(r"\([^)]*\)", " ", s)
    core = re.sub(r"[^a-z0-9]+", " ", core).strip()
    return core


DISTRICT_PATTERNS: list[tuple[str, str]] = [
    (r"\b(?:downtown|burj khalifa|dubai mall|souk al bahar|address downtown|palace downtown|vida downtown|fountain views)\b", "Downtown Dubai"),
    (r"\b(?:palm jumeirah|the palm|atlantis|five palm|w dubai.*palm|waldorf.*palm|sofitel.*palm|anantara.*palm|marriott resort palm|nakheel|palm west|west beach|st\.?\s*regis.*palm|fairmont.*palm|mileo)\b", "Palm Jumeirah"),
    (r"\b(?:bluewaters|caesars|banyan tree|ain dubai)\b", "Bluewaters"),
    (r"\b(?:jbr|jumeirah beach residence|five luxe|the walk|the beach.*jbr|ritz-carlton.*dubai|address beach resort|delta hotels.*jbr|ja ocean view|hilton dubai jumeirah|movenpick.*jbr|sheraton jumeirah|amwaj rotana)\b", "JBR"),
    (r"\b(?:dubai creek|creek harbour|park hyatt|sheraton dubai creek|address grand creek|address creek harbour|vida creek|al seef)\b", "Dubai Creek"),
    (r"\b(?:dubai harbour|harbour)\b", "Dubai Harbour"),
    (r"\b(?:dubai marina|pier 7|grosvenor house|le royal meridien|intercontinental dubai marina|millennium place marina|address dubai marina|crowne plaza.*marina|ciel dubai marina|marina promenade|vida dubai marina)\b", "Dubai Marina"),
    (r"\b(?:al sufouh|royal mirage|one&only royal mirage)\b", "Al Sufouh"),
    (r"\b(?:business bay|sls dubai|jw marriott marquis|st\.?\s*regis downtown|paramount|canal central|first collection business bay|me dubai|the opus|oberoi|anantara downtown|taj dubai|pullman.*downtown|renaissance business bay)\b", "Business Bay"),
    (r"\b(?:difc|dubai international financial centre|gate village|four seasons.*difc|ritz-carlton.*difc|waldorf.*difc)\b", "DIFC"),
    (r"\b(?:jvc|jumeirah village circle|five jvc|first collection.*jvc|holiday inn.*jvc)\b", "JVC"),
    (r"\b(?:festival city|dfcm|intercontinental.*festival)\b", "Dubai Festival City"),
    (r"\b(?:al habtoor|habtoor|v hotel|hilton dubai al habtoor)\b", "Al Habtoor City"),
    (r"\b(?:city walk|la ville)\b", "City Walk"),
    (r"\b(?:madinat jumeirah|al qasr|mina a'?salam|al naseem|burj al arab|jumeirah beach hotel|umm suqeim)\b", "Madinat Jumeirah"),
    (r"\b(?:jumeirah|four seasons.*jumeirah|mandarin oriental|bulgari|nikki beach|pearl jumeirah|la mer|j1 beach)\b", "Jumeirah"),
    (r"\b(?:barsha heights|tecom|tryp by wyndham|media rotana|grand millennium)\b", "Barsha Heights"),
    (r"\b(?:al barsha|mall of the emirates|kempinski.*emirates|hessa|studio city|studio one)\b", "Al Barsha"),
    (r"\b(?:dubai hills|hills estate)\b", "Dubai Hills"),
    (r"\b(?:sheikh zayed|szr|world trade centre|wtc|emirates towers|one&only one za'?abeel|za'?abeel|conrad dubai|shangri-la|fairmont dubai|millennium plaza|h dubai)\b", "Sheikh Zayed Road"),
    (r"\b(?:al jaddaf|palazzo versace|marriott.*al jaddaf)\b", "Al Jaddaf"),
    (r"\b(?:deira|garhoud|al garhoud|al bustan|le meridien dubai|irish village|creekside)\b", "Deira / Garhoud"),
    (r"\b(?:zabeel park|zabeel)\b", "Zabeel"),
    (r"\b(?:dubai polo|equestrian club|arabian ranches)\b", "Arabian Ranches"),
    (r"\b(?:expo city|al wasl plaza)\b", "Expo City Dubai"),
    (r"\b(?:bab al shams|al marmoom|desert)\b", "Desert / Al Marmoom"),
]


def infer_district(*texts: str, default: str = "Dubai") -> str:
    """Infer a standardized Dubai district label from venue/hotel/area text."""
    combined = " ".join(t for t in texts if t)
    low = ascii_fold(combined)
    for pattern, label in DISTRICT_PATTERNS:
        if re.search(pattern, low):
            return label
    return default


def infer_tab(title: str, desc: str = "", category_hint: str = "") -> str:
    """Classify an event into 'nightlife', 'fireworks', 'transit', or 'galas'."""
    blob = ascii_fold(f"{title} {desc} {category_hint}")
    # Pure nightlife / club / DJ / party / beach club venues
    nightlife_kw = (
        "nightclub", "club night", "afterparty", "after-party", "dj ", "dj,",
        "pool party", "beach party", "beach club", "party", "bar & lounge",
        "rooftop party", "toyroom", "bling", "penthouse", "bohemia", "pacha",
        "tap house", "pub", "house music", "techno", "hip-hop", "r&b",
        "private pod", "sky lounge",
    )
    dining_kw = ("gala dinner", "gala buffet", "set menu", "set-menu", "dinner", "trattoria", "steakhouse", "osteria", "restaurant", "brunch")

    cat_low = ascii_fold(category_hint)
    if cat_low in ("party", "nightlife", "club", "beach party"):
        return "nightlife"
    if cat_low in ("gala dinner", "dinner", "brunch"):
        return "galas"

    is_nl = any(k in blob for k in nightlife_kw)
    is_dining = any(k in blob for k in dining_kw)
    if is_nl and not is_dining:
        return "nightlife"
    if any(k in blob for k in ("toyroom", "bling", "pacha", "bohemia", "goose island", "club night", "nightclub")):
        return "nightlife"
    return "galas"


def infer_tags(tab: str, title: str, desc: str = "", family_flag: bool | None = None, price: str = "") -> list[str]:
    """Infer standard UI tags: 'free', 'family', '21+'."""
    blob = ascii_fold(f"{title} {desc} {price}")
    tags: list[str] = []
    if re.search(r"\bfree\b", ascii_fold(price)) and "alcohol-free" not in ascii_fold(price):
        tags.append("free")
    if family_flag is True or any(k in blob for k in ("family-friendly", "family friendly", "kids", "children", "all ages")):
        if "21+" not in blob and "adults only" not in blob:
            tags.append("family")
    if tab == "nightlife" or any(k in blob for k in ("21+", "adults only", "nightclub", "club night", "toyroom", "bling")):
        if "family" not in tags:
            tags.append("21+")
    return tags


def format_time_range(raw: str) -> str:
    """Normalize shorthand times like '8pm to 3am' -> '8:00 PM – 3:00 AM'."""
    s = clean_ws(raw)
    if not s:
        return "Thu, Dec 31 Evening"

    def _fmt_tok(match: re.Match[str]) -> str:
        hr = match.group(1)
        mn = match.group(2) or "00"
        ap = match.group(3).upper()
        return f"{hr}:{mn} {ap}"

    s = re.sub(r"\bmidnight\b", "12:00 AM", s, flags=re.I)
    s = re.sub(r"\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b", _fmt_tok, s, flags=re.I)
    s = re.sub(r"\s+(?:to|-|–)\s+", " – ", s, flags=re.I)
    s = re.sub(r"\bfrom\b", "From", s)
    return s


@dataclass
class ScraperResult:
    """Output container for a single scraper or alert monitor."""

    source: str
    url: str
    ok: bool = True
    error: str | None = None
    scanned_count: int = 0
    candidates: list[dict[str, Any]] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)


class Deduplicator:
    """Deduplicate scraped NYE items against live listings.json."""

    def __init__(self, existing_items: list[dict[str, Any]]) -> None:
        self.existing_items = existing_items
        self.by_id: dict[str, dict[str, Any]] = {}
        self.by_url: dict[str, dict[str, Any]] = {}
        self.existing_cores: dict[str, dict[str, Any]] = {}
        self.existing_segments: list[tuple[str, set[str], dict[str, Any]]] = []
        self.existing_title_blobs: list[tuple[str, dict[str, Any]]] = []

        for item in existing_items:
            self._index_item(item)

    def _index_item(self, item: dict[str, Any]) -> None:
        item_id = item.get("id", "")
        if item_id:
            self.by_id[item_id] = item
        norm_url = normalize_url(item.get("url", ""))
        if norm_url:
            self.by_url[norm_url] = item

        title = item.get("title", "")
        title_folded = ascii_fold(title)
        self.existing_title_blobs.append((title_folded, item))

        core = normalize_venue_core(title)
        if core:
            self.existing_cores[core] = item

        # Split composite curated titles like "Palace Downtown (Al Bayt, Ewaan & Thiptara)"
        # or "Bohemia (Sonny Fodera) & The Penthouse"
        segments: list[str] = [title]
        for paren in re.findall(r"\(([^)]+)\)", title):
            segments.append(paren)
            for sub in re.split(r"\s*(?:,|&|\+|/|·|\|)\s*", paren):
                if sub.strip():
                    segments.append(sub.strip())
        no_paren = re.sub(r"\([^)]*\)", " ", title)
        for part in re.split(r"\s*(?:&|\+|/|·|\||—)\s*", no_paren):
            if part.strip():
                segments.append(part.strip())

        for seg in segments:
            seg_core = normalize_venue_core(seg)
            toks = canonical_tokens(seg)
            if seg_core and len(seg_core) >= 4:
                self.existing_segments.append((seg_core, toks, item))

    def _find_fuzzy_match(self, candidate: dict[str, Any]) -> dict[str, Any] | None:
        cand_title = candidate.get("title", "")
        cand_core = normalize_venue_core(cand_title)
        cand_tokens = canonical_tokens(cand_title)
        cand_core_tokens = canonical_tokens(re.sub(r"\([^)]*\)", " ", cand_title))

        if cand_core and cand_core in self.existing_cores:
            return self.existing_cores[cand_core]

        # Check substring containment against composite curated titles (e.g. "The Penthouse", "PAWSA", "ZETA Seventy Seven", "CÉ LA VI", "Ewaan")
        for seg_core, seg_tokens, existing in self.existing_segments:
            if not cand_core:
                continue
            if cand_core == seg_core:
                return existing
            if len(cand_core) >= 6 and len(seg_core) >= 6:
                if cand_core in seg_core or seg_core in cand_core:
                    if len(cand_core_tokens) >= 1 and len(seg_tokens) >= 1:
                        overlap = cand_core_tokens & seg_tokens
                        if overlap and (
                            overlap == cand_core_tokens
                            or overlap == seg_tokens
                            or len(overlap) >= 2
                        ):
                            if seg_core not in (
                                "five palm jumeirah",
                                "five luxe jbr",
                                "five jvc",
                                "atlantis the palm",
                                "the first collection",
                                "fairmont the palm",
                                "sofitel dubai the palm",
                                "address creek harbour",
                                "address dubai mall",
                                "jumeirah al qasr",
                            ):
                                return existing

        # Check if a distinctive multi-word venue/artist name is already covered inside
        # an existing curated card's description or title (e.g. "Indo Warehouse" in nl-five,
        # "Katy Perry" in fw-atlantis, "Festival Bay" in fw-dfcm)
        cand_dist = ascii_fold(candidate.get("district", ""))
        cand_folded = ascii_fold(cand_title)
        for existing in self.existing_items:
            ex_dist = ascii_fold(existing.get("district", ""))
            ex_title = ascii_fold(existing.get("title", ""))
            ex_desc = ascii_fold(existing.get("desc", ""))
            ex_blob = f"{ex_title} {ex_desc}"

            if len(cand_core) >= 8 and len(cand_core_tokens) >= 2 and cand_core in ex_desc:
                if (cand_dist and cand_dist in ex_dist) or (cand_tokens & canonical_tokens(ex_title)):
                    return existing

            # Same-district match when candidate mentions a distinctive headliner or venue already in existing card
            if cand_dist and ex_dist and (cand_dist in ex_dist or ex_dist in cand_dist):
                for phrase in ("katy perry", "festival bay", "dubai festival city mall", "burj park", "sonny fodera", "argy", "pawsa", "blond ish", "bedouin"):
                    if phrase in cand_folded and phrase in ex_blob:
                        return existing

        # High Jaccard token similarity on full title (venue + hotel)
        if len(cand_tokens) >= 2:
            for _, seg_tokens, existing in self.existing_segments:
                if len(seg_tokens) < 2:
                    continue
                inter = cand_tokens & seg_tokens
                union = cand_tokens | seg_tokens
                if len(inter) >= 2 and (len(inter) / len(union)) >= 0.72:
                    return existing

        return None

    @staticmethod
    def _meaningful_update(existing: dict[str, Any], candidate: dict[str, Any]) -> list[str]:
        """Detect meaningful changes on an already-tracked same-source item."""
        changes: list[str] = []

        # Status upgrade: pending -> confirmed (always propagate!)
        if existing.get("status") == "pending" and candidate.get("status") == "confirmed":
            changes.append("status confirmed")

        # Only overwrite price in-place on scraper-owned items (exact same ID) to avoid
        # clobbering hand-curated multi-venue/multi-tier pricing notes on curated cards.
        if existing.get("id") != candidate.get("id"):
            return changes

        old_nums = re.findall(r"\d[\d,]*", existing.get("price", ""))
        new_nums = re.findall(r"\d[\d,]*", candidate.get("price", ""))
        if new_nums and old_nums:
            old_vals = [int(n.replace(",", "")) for n in old_nums]
            new_vals = [int(n.replace(",", "")) for n in new_nums]
            # Ignore tiny FX rounding jitter (< 3%) on converted ticket prices
            old_min, new_min = min(old_vals), min(new_vals)
            if old_min > 0 and abs(new_min - old_min) / old_min >= 0.03:
                changes.append(f"price {existing.get('price')} -> {candidate.get('price')}")
        elif new_nums and not old_nums and existing.get("price", "").lower() in ("tbc", "tba", "pending", ""):
            changes.append(f"price announced: {candidate.get('price')}")

        return changes

    def classify(
        self, candidate: dict[str, Any]
    ) -> tuple[str, dict[str, Any] | None, list[str]]:
        """
        Classify candidate as:
        - ('new', None, []) -> brand new listing not in listings.json
        - ('update', existing, reasons) -> same-source tracked listing with meaningful update
        - ('duplicate', existing, []) -> already present, no delta needed
        """
        cid = candidate.get("id", "")
        curl = normalize_url(candidate.get("url", ""))

        # 1. Exact ID or exact URL match
        same_item = self.by_id.get(cid) or (self.by_url.get(curl) if curl else None)
        if same_item is not None:
            reasons = self._meaningful_update(same_item, candidate)
            if reasons:
                return "update", same_item, reasons
            return "duplicate", same_item, []

        # 2. Cross-source canonical venue deduplication
        fuzzy = self._find_fuzzy_match(candidate)
        if fuzzy is not None:
            return "duplicate", fuzzy, []

        return "new", None, []

    def register(self, item: dict[str, Any]) -> None:
        """Index a newly accepted delta item so later scrapers in the same run don't duplicate it."""
        self._index_item(item)
