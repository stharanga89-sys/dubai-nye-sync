#!/usr/bin/env node
/**
 * Zero-Cost Daily Dubai Concierge Highlights Generator (No AI API / No Billing)
 * Fetches live public RSS feeds from Dubai lifestyle publications, prunes
 * expired or non-editorial items by Asia/Dubai date, filters out listicles,
 * weather/RTA/B2B notices, and produces 100% guest-facing luxury copy with
 * complete-sentence summaries and venue/experience chips (zero publisher tags).
 * Zero external npm dependencies (Node 18/20+ native fetch).
 */

import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const OUT_PATH = resolve(process.env.FEED_OUT_PATH || 'concierge-highlights/public/feed.json');
const MAX_ITEMS = 7;
const MAX_AGE_DAYS = 10;
const USER_AGENT =
  process.env.FEED_USER_AGENT ||
  'ConciergeHighlightsFeed/1.0 (+https://github.com/stharanga89-sys/dubai-nye-sync)';

const RSS_SOURCES = [
  { name: "What's On Dubai", url: 'https://whatson.ae/dubai/feed/', defaultCat: 'Lifestyle & Dining' },
  { name: 'Secret Dubai', url: 'https://secretdubai.co/feed/', defaultCat: 'City Highlights' },
  { name: 'Time Out Dubai', url: 'https://www.timeoutdubai.com/things-to-do/feed', defaultCat: 'Culture & Events' },
  { name: 'Time Out Dubai', url: 'https://www.timeoutdubai.com/feed', defaultCat: 'Fine Dining' },
  { name: 'Caterer Middle East', url: 'https://www.caterermiddleeast.com/feed', defaultCat: 'Fine Dining' },
];

const PUBLISHER_NAMES = new Set([
  "what's on dubai",
  'secret dubai',
  'time out dubai',
  'caterer middle east',
  'emirates woman',
  'esquire middle east',
  'lovin dubai',
]);

const now = new Date();
const dubaiParts = Object.fromEntries(
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dubai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .formatToParts(now)
    .map((p) => [p.type, p.value]),
);
const dubaiIso = `${dubaiParts.year}-${dubaiParts.month}-${dubaiParts.day}`;
const dubaiDisplay = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Dubai',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
}).format(now);
const dubaiDay = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Dubai',
  weekday: 'long',
}).format(now);
const dubaiTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Dubai',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
}).format(now);

function addDaysIso(isoDate, days) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function decodeHtml(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/(p|div|h[1-6]|li|br)>/gi, '. ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#39;|&apos;/g, "'")
    .replace(/&#8217;|&#x2019;/g, '’')
    .replace(/&#8216;|&#x2018;/g, '‘')
    .replace(/&#8220;|&#x201C;/g, '“')
    .replace(/&#8221;|&#x201D;/g, '”')
    .replace(/&#8211;|&#x2013;/g, '–')
    .replace(/&#8212;|&#x2014;/g, '—')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/([.!?])\s*\./g, '$1')
    .replace(/\.{2,}/g, '.')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripWpBoilerplate(text) {
  return String(text || '')
    .replace(/The post\s+[\s\S]*?appeared first on\s+[^.]*\.?/gi, '')
    .replace(/^Sponsored:\s*/i, '')
    .replace(/^Protected:\s*/i, '')
    .replace(/\bRead more\b.*$/i, '')
    .replace(/([.!?])\s*\./g, '$1')
    .replace(/\.{2,}/g, '.')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTag(xml, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = xml.match(re);
  return m ? decodeHtml(m[1]) : '';
}

function extractAllTags(xml, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'gi');
  const out = [];
  let m;
  while ((m = re.exec(xml)) !== null) {
    const v = decodeHtml(m[1]);
    if (v) out.push(v);
  }
  return out;
}

function slugify(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56);
}

const BLOCKED_CONTENT =
  /\b(weather|forecast|rough seas|blowing dust|rain warning|meteor shower|rta|road closure|traffic diversion|metro|dubai metro|tram|bus route|winter getaway|airfares?|flights?|explained|how to make your|salik|parking fee|fuel price|petrol price|sponsored|partner content|advise guests|back of house|water quality|operator|pastry teams|staffing|recruitment|appointment|gm named|general manager|ipo|earnings|megaproject|masterplan|housing|real estate|visa|immigration|fines?|protected:)\b/i;

const LISTICLE_OR_ROUNDUP =
  /(^\d+\s+(best|top|amazing|fun|great|stylish|luxury|places|things|events|ways|restaurants|bars|cafes|clubs|brunches|concerts|festive|christmas|new year|nye|experiences|reasons|spots|dishes|drinks|hotels)\b|\b(unmissable events|things to do in dubai|things to do this|places to celebrate|places to have on your|where to celebrate|where to eat|roundup|everything we know|complete guide|ultimate guide|guide to|here['’]s how to book)\b)/i;

const OTHER_CITIES_ONLY =
  /\b(abu dhabi|ras al khaimah|rak\b|al marjan|sharjah|fujairah|ajman|riyadh|jeddah|doha|qatar|bahrain|oman|muscat|saudi|ksa)\b/i;

const LIFESTYLE_SIGNAL =
  /\b(dubai|dsf|restaurant|dining|brunch|chef|michelin|beach club|pool|concert|live|festival|market|festive|christmas|winter|nye|new year|fireworks|drone|lounge|bar|rooftop|hotel|resort|spa|opera|theatre|cabaret|comedy|comedian|comedienne|pop-up|opening|opens|new|difc|jbr|palm jumeirah|downtown|marina|expo city|bluewaters|madinat|creek|jumeirah|hatta)\b/i;

const DUBAI_DISTRICTS = [
  [/\bdowntown dubai\b|\bburj khalifa\b|\bdubai mall\b|\bdubai opera\b/i, 'Downtown Dubai'],
  [/\bdifc\b/i, 'DIFC'],
  [/\bpalm jumeirah\b|\batlantis\b/i, 'Palm Jumeirah'],
  [/\bjbr\b|\bjumeirah beach residence\b/i, 'JBR'],
  [/\bdubai marina\b/i, 'Dubai Marina'],
  [/\bbluewaters\b/i, 'Bluewaters Island'],
  [/\bmadinat jumeirah\b/i, 'Madinat Jumeirah'],
  [/\bexpo city\b/i, 'Expo City Dubai'],
  [/\bdubai festival city\b|\bfestival bay\b/i, 'Festival Bay'],
  [/\bdubai media city\b|\bmedia city amphitheatre\b/i, 'Dubai Media City'],
  [/\bnad al sheba\b/i, 'Nad Al Sheba'],
  [/\bcity walk\b|\bcoca-cola arena\b/i, 'City Walk'],
  [/\balserkal\b/i, 'Alserkal Avenue'],
  [/\bdubai harbour\b/i, 'Dubai Harbour'],
  [/\bdubai creek\b/i, 'Dubai Creek'],
  [/\bhatta\b/i, 'Hatta, Dubai'],
  [/\bemirates towers\b/i, 'Emirates Towers'],
  [/\bbusiness bay\b/i, 'Business Bay'],
  [/\bmeydan\b/i, 'Meydan'],
  [/\bjumeirah\b/i, 'Jumeirah'],
];

function classifyCategory(title, desc, cats, fallback) {
  const blob = `${title} ${desc} ${cats.join(' ')}`.toLowerCase();
  if (/christmas|winter|festive|santa|nye|new year/.test(blob)) return 'Festive Season';
  if (/concert|live music|gig|dj|opera|cabaret|comedy|comedian|comedienne|stand[\s-]up|festival|drone|fireworks|show|stage/.test(blob)) {
    return 'Live Music & Events';
  }
  if (/beach club|pool|waterfront|marina|jbr|bluewaters/.test(blob)) return 'Beach & Waterfront';
  if (/restaurant|dining|brunch|bakery|café|cafe|bistro|chef|bar|rooftop|lounge|menu|culinary|market/.test(blob)) {
    return 'Fine Dining';
  }
  if (/hotel|resort|spa|staycation|suite/.test(blob)) return 'Luxury Hospitality';
  return fallback || 'City Highlights';
}

function classifyStatus(title, desc, pubDate) {
  const blob = `${title} ${desc}`.toLowerCase();
  const ageHours = pubDate ? (Date.now() - pubDate.getTime()) / 3600000 : 48;
  if (/today|tonight|this weekend|happening now|live now|returns/.test(blob)) return 'happening';
  if (/opens|opening|new |launched|landed|debuts|arrives/.test(blob) || ageHours <= 36) return 'new';
  return 'upcoming';
}

function cleanTitle(rawTitle) {
  let t = String(rawTitle || '')
    .replace(/\s*[—–-]\s*and here['’]s how.*$/i, '')
    .replace(/\s+and here['’]s how.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length > 95) {
    const dashIdx = t.indexOf(' — ');
    if (dashIdx >= 28 && dashIdx <= 85) {
      t = t.slice(0, dashIdx).trim();
    } else {
      const cut = t.slice(0, 95);
      const idx = Math.max(cut.lastIndexOf(': '), cut.lastIndexOf(', '));
      if (idx > 40) t = cut.slice(0, idx).trim();
    }
  }
  return t;
}

function extractCleanSummary(rawDesc, rawContent, title) {
  const cleanedDesc = stripWpBoilerplate(rawDesc);
  const cleanedContent = stripWpBoilerplate(rawContent);
  const sourceText = cleanedDesc.length >= 65 ? cleanedDesc : cleanedContent || cleanedDesc;
  if (!sourceText || sourceText.length < 40) return '';

  // Split into complete sentences (ending with . ! or ?)
  const rawSentences = sourceText
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.replace(/\.{2,}$/, '.').trim())
    .filter((s) => s.length >= 25);

  const normTitle = title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const SKIP_SENTENCE =
    /^(watch inside|mark your calendars|take a break|read along|click here|sign up|subscribe|give your .* an upgrade|there is no excerpt|download now)/i;

  const picked = [];
  let totalLen = 0;

  for (const s of rawSentences) {
    if (SKIP_SENTENCE.test(s)) continue;
    if (!/[.!]$/.test(s)) continue; // skip rhetorical teaser questions (?) and fragments
    if (s.includes('…') || s.includes('...')) continue;
    const normS = s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (normS === normTitle || normTitle.includes(normS)) continue;

    // Clean casual exclamation marks into refined editorial periods
    const refined = s.replace(/!+$/, '.').replace(/\.{2,}$/, '.');
    if (picked.length === 0 && refined.length <= 230) {
      picked.push(refined);
      totalLen = refined.length;
    } else if (picked.length > 0 && totalLen + 1 + refined.length <= 230) {
      picked.push(refined);
      totalLen += 1 + refined.length;
      if (picked.length >= 2) break;
    } else if (picked.length > 0) {
      break;
    }
  }

  return picked.join(' ').trim();
}

function detectDistrict(text) {
  for (const [re, label] of DUBAI_DISTRICTS) {
    if (re.test(text)) return label;
  }
  return 'Dubai';
}

function buildGuestChips(category, status, title, combinedText) {
  const chips = [];
  const district = detectDistrict(combinedText);
  chips.push(district);
  if (category && category !== district) chips.push(category);

  const cue =
    status === 'happening'
      ? 'Happening Now'
      : status === 'upcoming'
        ? 'Upcoming Highlight'
        : /opening|opens|new |debuts|landed/.test(title.toLowerCase())
          ? 'New Opening'
          : 'Seasonal Highlight';
  if (!chips.includes(cue)) chips.push(cue);
  return chips.slice(0, 3);
}

function isPolishedGuestItem(item) {
  if (!item || !item.id || !item.title || !item.summary) return false;
  const combined = `${item.title} ${item.summary}`;
  if (BLOCKED_CONTENT.test(combined)) return false;
  if (LISTICLE_OR_ROUNDUP.test(item.title)) return false;
  if (/Curated from Dubai's latest luxury dining/i.test(item.summary)) return false;
  if (/…|\.\.\./.test(item.summary)) return false;
  if (Array.isArray(item.chips)) {
    for (const c of item.chips) {
      if (PUBLISHER_NAMES.has(String(c || '').toLowerCase().trim())) return false;
    }
  }
  return true;
}

async function fetchRss(source) {
  const res = await fetch(source.url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/rss+xml, application/xml, text/xml, */*',
    },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const xml = await res.text();
  const itemMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];
  const items = [];

  for (const block of itemMatches) {
    const rawTitle = extractTag(block, 'title');
    const rawDesc = extractTag(block, 'description');
    const rawContent = extractTag(block, 'content:encoded');
    const pubRaw = extractTag(block, 'pubDate');
    const cats = extractAllTags(block, 'category');
    const pubDate = pubRaw ? new Date(pubRaw) : null;
    if (!rawTitle || !pubDate || Number.isNaN(pubDate.getTime())) continue;

    const ageDays = (Date.now() - pubDate.getTime()) / 86400000;
    if (ageDays > MAX_AGE_DAYS || ageDays < -1) continue;

    const title = cleanTitle(rawTitle);
    const combined = `${title} ${stripWpBoilerplate(rawDesc)} ${stripWpBoilerplate(rawContent).slice(0, 500)} ${cats.join(' ')}`;
    if (BLOCKED_CONTENT.test(combined)) continue;
    if (LISTICLE_OR_ROUNDUP.test(title)) continue;
    if (OTHER_CITIES_ONLY.test(title) && !/\bdubai\b/i.test(title)) continue;
    if (!LIFESTYLE_SIGNAL.test(combined)) continue;

    const summary = extractCleanSummary(rawDesc, rawContent, title);
    if (!summary || summary.length < 40) continue;

    const category = classifyCategory(title, summary, cats, source.defaultCat);
    const status = classifyStatus(title, summary, pubDate);
    const expiresAfter = status === 'happening' ? addDaysIso(dubaiIso, 3) : addDaysIso(dubaiIso, 7);
    const dateWindow =
      status === 'happening'
        ? `${dubaiDay} Highlight`
        : status === 'new'
          ? 'New in Dubai'
          : 'Upcoming in Dubai';

    items.push({
      id: slugify(title),
      status,
      expiresAfter,
      category,
      dateWindow,
      title,
      summary,
      chips: buildGuestChips(category, status, title, combined),
      _pubMs: pubDate.getTime(),
      _isLiveRss: true,
    });
  }
  return items;
}

function loadActiveExisting() {
  if (!existsSync(OUT_PATH)) return [];
  try {
    const existing = JSON.parse(readFileSync(OUT_PATH, 'utf8'));
    if (!Array.isArray(existing.items)) return [];
    return existing.items.filter((item) => {
      if (!isPolishedGuestItem(item)) return false;
      if (item.expiresAfter && /^\d{4}-\d{2}-\d{2}$/.test(item.expiresAfter)) {
        return item.expiresAfter >= dubaiIso;
      }
      return true;
    });
  } catch {
    return [];
  }
}

function normalizeKey(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .slice(0, 5)
    .join(' ');
}

async function run() {
  console.log(`Syncing zero-cost Dubai RSS highlights for ${dubaiDisplay} (${dubaiIso})...`);

  const results = await Promise.allSettled(RSS_SOURCES.map((s) => fetchRss(s)));
  const rssCandidates = [];
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    if (r.status === 'fulfilled') {
      console.log(`  ✓ ${RSS_SOURCES[i].name}: ${r.value.length} qualified items`);
      rssCandidates.push(...r.value);
    } else {
      console.warn(`  ! ${RSS_SOURCES[i].name} skipped: ${r.reason?.message || r.reason}`);
    }
  }

  // Sort fresh RSS candidates newest first
  rssCandidates.sort((a, b) => b._pubMs - a._pubMs);

  // Keep still-active polished highlights from existing feed.json (up to 4)
  const existingActive = loadActiveExisting().slice(0, 4);
  const seenIds = new Set();
  const seenKeys = new Set();
  const merged = [];

  for (const item of [...existingActive, ...rssCandidates]) {
    if (merged.length >= MAX_ITEMS) break;
    const key = normalizeKey(item.title);
    if (seenIds.has(item.id) || seenKeys.has(key)) continue;
    seenIds.add(item.id);
    seenKeys.add(key);
    const { _pubMs, _isLiveRss, ...clean } = item;
    merged.push(clean);
  }

  if (merged.length === 0) {
    throw new Error('No active or fresh RSS highlights found — aborting without overwriting feed.json.');
  }

  const order = { happening: 0, new: 1, upcoming: 2 };
  merged.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9));

  const payload = {
    meta: {
      dateDisplay: dubaiDisplay,
      dayOfWeek: dubaiDay,
      statusPill: `Live ${dubaiDay} Highlights • Updated ${dubaiTime} GST`,
      ttlSeconds: 86400,
    },
    items: merged,
  };

  writeFileSync(OUT_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log(`Wrote ${merged.length} highlights to ${OUT_PATH}`);
}

run().catch((err) => {
  console.error('Daily feed sync failed:', err.message);
  process.exit(1);
});
