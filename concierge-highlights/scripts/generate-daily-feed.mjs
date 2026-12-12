#!/usr/bin/env node
/**
 * Zero-Cost Daily Dubai Concierge Highlights Generator (No AI API / No Billing)
 * Fetches live public RSS feeds from authoritative Dubai lifestyle publications,
 * prunes expired items by Asia/Dubai date, merges fresh Dubai-only highlights
 * with active seasonal/multi-day items, and writes concierge-highlights/public/feed.json.
 * Zero external npm dependencies (Node 20+ native fetch).
 */

import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const OUT_PATH = resolve(process.env.FEED_OUT_PATH || 'concierge-highlights/public/feed.json');
const MAX_ITEMS = 7;
const MAX_AGE_DAYS = 10;

const RSS_SOURCES = [
  { name: 'Time Out Dubai', url: 'https://www.timeoutdubai.com/things-to-do/feed', defaultCat: 'Culture & Events' },
  { name: 'Time Out Dubai', url: 'https://www.timeoutdubai.com/feed', defaultCat: 'Fine Dining' },
  { name: "What's On Dubai", url: 'https://whatson.ae/dubai/feed/', defaultCat: 'Lifestyle & Dining' },
  { name: 'Secret Dubai', url: 'https://secretdubai.co/feed/', defaultCat: 'City Highlights' },
  { name: 'Caterer Middle East', url: 'https://www.caterermiddleeast.com/feed', defaultCat: 'Fine Dining' },
];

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

const BLOCKED_CONTENT = /\b(weather|forecast|rough seas|blowing dust|rain warning|rta|road closure|traffic diversion|metro|dubai metro|tram|bus route|winter getaway|airfares?|flights?|explained|how to make your|salik|parking fee|fuel price|petrol price|sponsored|partner content|advise guests|back of house|water quality|operator|pastry teams|staffing|recruitment|appointment|gm named|general manager|ipo|earnings|megaproject|masterplan|housing|real estate|visa|immigration|fines?)\b/i;

const OTHER_CITIES_ONLY = /\b(abu dhabi|ras al khaimah|rak\b|al marjan|sharjah|fujairah|ajman|riyadh|jeddah|doha|qatar|bahrain|oman|muscat|saudi|ksa)\b/i;

const LIFESTYLE_SIGNAL = /\b(dubai|dsf|restaurant|dining|brunch|chef|michelin|beach club|pool|concert|live|festival|market|festive|christmas|winter|nye|new year|fireworks|drone|lounge|bar|rooftop|hotel|resort|spa|opera|theatre|cabaret|pop-up|opening|opens|new|difc|jbr|palm jumeirah|downtown|marina|expo city|bluewaters|madinat|creek|jumeirah)\b/i;

function classifyCategory(title, desc, cats, fallback) {
  const blob = `${title} ${desc} ${cats.join(' ')}`.toLowerCase();
  if (/christmas|winter|festive|santa|nye|new year/.test(blob)) return 'Festive Season';
  if (/concert|live music|gig|dj|opera|cabaret|festival|drone|fireworks|show/.test(blob)) return 'Live Music & Events';
  if (/beach club|pool|waterfront|marina|jbr|bluewaters/.test(blob)) return 'Beach & Waterfront';
  if (/restaurant|dining|brunch|bakery|café|cafe|bistro|chef|bar|rooftop|lounge|menu/.test(blob)) return 'Fine Dining';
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

function cleanSummary(desc, title) {
  let s = desc
    .replace(new RegExp(`The post\\s+.*?appeared first on\\s+.*$`, 'i'), '')
    .replace(/^Sponsored:\s*/i, '')
    .trim();
  if (!s || s.length < 35 || s.toLowerCase() === title.toLowerCase()) {
    s = `${title}. Curated from Dubai's latest luxury dining, culture, and seasonal lifestyle calendar.`;
  }
  if (s.length > 210) {
    const cut = s.slice(0, 207);
    const lastStop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf(' '));
    s = (lastStop > 100 ? cut.slice(0, lastStop) : cut).replace(/[.,;:\s]+$/, '') + '…';
  }
  if (!/[.!?…]$/.test(s)) s += '.';
  return s;
}

function buildChips(category, sourceName, status) {
  const chips = [];
  if (status === 'happening') chips.push('Happening in Dubai');
  else if (status === 'new') chips.push('Newly Featured');
  else chips.push('Upcoming');
  chips.push(category);
  chips.push(sourceName);
  return chips.slice(0, 3);
}

async function fetchRss(source) {
  const res = await fetch(source.url, {
    headers: {
      'User-Agent': 'ConciergeHighlightsFeed/1.0 (+https://github.com/stharanga89-sys/dubai-nye-sync)',
      Accept: 'application/rss+xml, application/xml, text/xml, */*',
    },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const xml = await res.text();
  const itemMatches = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];
  const items = [];

  for (const block of itemMatches) {
    const title = extractTag(block, 'title');
    const rawDesc = extractTag(block, 'description');
    const rawContent = extractTag(block, 'content:encoded');
    const description = rawDesc.length >= 60 ? rawDesc : (rawContent || rawDesc);
    const pubRaw = extractTag(block, 'pubDate');
    const cats = extractAllTags(block, 'category');
    const pubDate = pubRaw ? new Date(pubRaw) : null;
    if (!title || !pubDate || Number.isNaN(pubDate.getTime())) continue;

    const ageDays = (Date.now() - pubDate.getTime()) / 86400000;
    if (ageDays > MAX_AGE_DAYS || ageDays < -1) continue;

    const combined = `${title} ${description} ${cats.join(' ')}`;
    if (BLOCKED_CONTENT.test(combined)) continue;
    if (OTHER_CITIES_ONLY.test(title) && !/\bdubai\b/i.test(title)) continue;
    if (!LIFESTYLE_SIGNAL.test(combined)) continue;

    const category = classifyCategory(title, description, cats, source.defaultCat);
    const status = classifyStatus(title, description, pubDate);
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
      title: title.slice(0, 110),
      summary: cleanSummary(description, title),
      chips: buildChips(category, source.name, status),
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
      if (!item || !item.id || !item.title) return false;
      if (BLOCKED_CONTENT.test(`${item.title} ${item.summary || ''}`)) return false;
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

  // Keep still-active multi-day/seasonal highlights from existing feed.json (up to 4)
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
