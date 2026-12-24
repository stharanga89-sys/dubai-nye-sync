#!/usr/bin/env node
/**
 * Zero-Cost Same-Day Dubai Concierge Highlights Generator (No AI API / No Billing)
 * Maximized for same-day luxury hotel concierge updates:
 * - Fetches live public RSS feeds from Dubai lifestyle publications
 * - Auto-prunes expired items & past single-day events by Asia/Dubai date
 * - Prioritizes same-day / tonight / now-open Dubai highlights first
 * - Extracts concrete Location, Dates, Timings, and Entry/Pricing for every card
 * - Zero listicles, zero weather/RTA/B2B notices, zero publisher chips, $0/mo.
 */

import { appendFileSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const OUT_PATH = resolve(process.env.FEED_OUT_PATH || 'concierge-highlights/public/feed.json');
const MAX_ITEMS = 7;
const MAX_AGE_DAYS = 10;
const USER_AGENT =
  process.env.FEED_USER_AGENT ||
  'ConciergeHighlightsFeed/1.0 (+https://github.com/stharanga89-sys/dubai-nye-sync)';

const RSS_SOURCES = [
  { name: "What's On Dubai", url: 'https://whatson.ae/feed/', defaultCat: 'Lifestyle & Dining' },
  { name: 'Secret Dubai', url: 'https://secretdubai.co/feed/', defaultCat: 'City Highlights' },
  { name: 'Emirates Woman', url: 'https://emirateswoman.com/feed/', defaultCat: 'Lifestyle & Dining' },
  { name: 'Esquire Middle East', url: 'https://www.esquireme.com/feed', defaultCat: 'Culture & Events' },
  { name: "Harper's Bazaar Arabia", url: 'https://www.harpersbazaararabia.com/feed', defaultCat: 'Culture & Events' },
];

const PUBLISHER_NAMES = new Set([
  "what's on dubai",
  'secret dubai',
  'time out dubai',
  'caterer middle east',
  'emirates woman',
  'esquire middle east',
  "harper's bazaar arabia",
  'lovin dubai',
]);

const MONTHS = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3,
  apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, september: 9, oct: 10, october: 10,
  nov: 11, november: 11, dec: 12, december: 12,
};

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
const dubaiYear = Number(dubaiParts.year);
const dubaiMonthNum = Number(dubaiParts.month);
const dubaiDayNum = Number(dubaiParts.day);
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
const dubaiMonthShort = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Dubai',
  month: 'short',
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

function decodeEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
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
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function decodeHtmlLines(str) {
  return decodeEntities(str)
    .replace(/<script[\s\S]*?<\/script>/gi, '\n')
    .replace(/<style[\s\S]*?<\/style>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|br|tr)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

function decodeProseOnly(str) {
  return decodeEntities(str)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<h[1-6][^>]*>[\s\S]*?<\/h[1-6]>/gi, ' ')
    .replace(/<\/(p|div|li|br)>/gi, '. ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/([.!?])\s*\./g, '$1')
    .replace(/\.{2,}/g, '.')
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeHtml(str) {
  return decodeHtmlLines(str)
    .replace(/\n+/g, '. ')
    .replace(/([.!?])\s*\./g, '$1')
    .replace(/\.{2,}/g, '.')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripWpBoilerplate(text) {
  return String(text || '')
    .replace(/The post\s+[\s\S]*?appeared first on\s+[^.\n]*\.?/gi, '')
    .replace(/^Sponsored:\s*/i, '')
    .replace(/^Protected:\s*/i, '')
    .replace(/\bRead more\b.*$/i, '')
    .replace(/([.!?])\s*\./g, '$1')
    .replace(/\.{2,}/g, '.')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractRawTag(xml, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = xml.match(re);
  return m ? m[1] : '';
}

function extractTag(xml, tag) {
  return decodeHtml(extractRawTag(xml, tag));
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

function trimLocationCleanly(loc, maxLen = 40) {
  let clean = String(loc || '').replace(/[.;,\s]+$/, '').trim();
  if (clean.length <= maxLen) return clean;
  // Keep up to the first 2 comma-separated parts (e.g., "Hatta Wadi Hub, Dubai-Hatta Road" -> "Hatta Wadi Hub, Hatta")
  const parts = clean.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2 && `${parts[0]}, ${parts[1]}`.length <= maxLen) {
    return `${parts[0]}, ${parts[1]}`;
  }
  if (parts[0].length <= maxLen) return parts[0];
  const cut = clean.slice(0, maxLen);
  const sp = cut.lastIndexOf(' ');
  return (sp > 18 ? cut.slice(0, sp) : cut).replace(/[,\s]+$/, '');
}

function compactDate(str) {
  return String(str || '')
    .replace(/\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s*/gi, '')
    .replace(/,?\s*\d{1,2}(?::\d{2})?\s*(?:am|pm)\s*(?:to|–|-)\s*\d{1,2}(?::\d{2})?\s*(?:am|pm)/gi, '')
    .replace(/\bJanuary\b/gi, 'Jan')
    .replace(/\bFebruary\b/gi, 'Feb')
    .replace(/\bMarch\b/gi, 'Mar')
    .replace(/\bApril\b/gi, 'Apr')
    .replace(/\bJune\b/gi, 'Jun')
    .replace(/\bJuly\b/gi, 'Jul')
    .replace(/\bAugust\b/gi, 'Aug')
    .replace(/\bSeptember\b/gi, 'Sep')
    .replace(/\bOctober\b/gi, 'Oct')
    .replace(/\bNovember\b/gi, 'Nov')
    .replace(/\bDecember\b/gi, 'Dec')
    .replace(/(\d)(st|nd|rd|th)\b/gi, '$1')
    .replace(/,?\s*\b202\d\b/g, '')
    .replace(/\s+to\s+/gi, '–')
    .replace(/\s+/g, ' ')
    .replace(/[,\s]+$/, '')
    .trim();
}

function compactTiming(str) {
  return String(str || '')
    .replace(/\bonwards\b/gi, '')
    .replace(/\s+to\s+/gi, '–')
    .replace(/\s+/g, ' ')
    .trim();
}

function isPastSingleDate(dateStr) {
  const dateOnly = compactDate(dateStr);
  if (!dateOnly || /[–-]|\band\b|\bthrough\b|\buntil\b/i.test(dateOnly)) return false;
  const m1 = dateOnly.match(/\b(\d{1,2})\s+([A-Za-z]+)/);
  const m2 = dateOnly.match(/\b([A-Za-z]+)\s+(\d{1,2})\b/);
  let day, mon;
  if (m1 && MONTHS[m1[2].toLowerCase()]) {
    day = Number(m1[1]);
    mon = MONTHS[m1[2].toLowerCase()];
  } else if (m2 && MONTHS[m2[1].toLowerCase()]) {
    mon = MONTHS[m2[1].toLowerCase()];
    day = Number(m2[2]);
  } else {
    return false;
  }
  let yr = dubaiYear;
  if (mon < dubaiMonthNum - 6) yr += 1;
  const iso = `${yr}-${String(mon).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return iso < dubaiIso;
}

function mentionsToday(text) {
  const t = String(text || '').toLowerCase();
  const todayPatterns = [
    new RegExp(`\\b${dubaiDayNum}\\s+${dubaiMonthShort.toLowerCase()}`),
    new RegExp(`\\b${dubaiMonthShort.toLowerCase()}[a-z]*\\s+${dubaiDayNum}\\b`),
    new RegExp(`\\b${dubaiDayNum}\\s+and\\s+\\d{1,2}\\s+${dubaiMonthShort.toLowerCase()}`),
    /\btoday\b|\btonight\b|\bhappening now\b|\bnow open\b|\bopen daily\b|\bofficially opened\b/,
  ];
  return todayPatterns.some((re) => re.test(t));
}

const BLOCKED_CONTENT =
  /\b(weather|forecast|rough seas|blowing dust|rain warning|meteor shower|rta|road closure|traffic diversion|metro|dubai metro|tram|bus route|winter getaway|airfares?|flights?|explained|how to make your|salik|parking fee|fuel price|petrol price|sponsored|partner content|advise guests|back of house|water quality|operator|pastry teams|staffing|recruitment|appointment|gm named|general manager|ipo|earnings|megaproject|masterplan|housing|real estate|visa|immigration|fines?|protected:|subway\b|mcdonald'?s|burger king|kfc\b|wendy'?s|popeyes|taco bell|domino'?s|pizza hut|papa john'?s|hardee'?s|dunkin'?|tim hortons|krispy kreme|carrefour|lulu hypermarket|buldak|protective goggles)\b/i;

const LISTICLE_OR_ROUNDUP =
  /(^(?:[2-9]|[1-9]\d)\s+(?:of\s+the\s+)?(?:best|top|amazing|fabulous|incredible|unforgettable|magical|iconic|epic|essential|stunning|glamorous|spectacular|exciting|unmissable|ultimate|wonderful|fun|great|stylish|luxury|new|must-try|must-visit|places|things|events|parties|deals|offers|ways|restaurants|bars|cafes|clubs|brunches|concerts|festive|christmas|new year|nye|experiences|reasons|spots|dishes|drinks|hotels)\b|\b(unmissable events|things to do in dubai|things to do this|places to celebrate|places to have on your|where to celebrate|where to eat|roundup|everything we know|complete guide|ultimate guide|guide to|to ring in 202\d)\b)/i;

const OTHER_CITIES_ONLY =
  /\b(abu dhabi|ras al khaimah|rak\b|al marjan|sharjah|fujairah|ajman|riyadh|jeddah|doha|qatar|bahrain|oman|muscat|saudi|ksa|scotland|glasgow|edinburgh|maldives|switzerland|mykonos)\b/i;

const LIFESTYLE_SIGNAL =
  /\b(dubai|dsf|restaurant|dining|brunch|chef|michelin|beach club|pool|concert|live music|festival|market|festive|christmas|winter|nye|new year|fireworks|drone|lounge|bar|rooftop|hotel|resort|spa|opera|theatre|cabaret|comedy|comedian|comedienne|pop-up|opening|opens|new|difc|jbr|palm jumeirah|downtown|marina|expo city|bluewaters|madinat|creek|jumeirah|hatta)\b/i;

const DUBAI_DISTRICTS = [
  [/\bjumeirah zabeel saray\b/i, 'Jumeirah Zabeel Saray, Palm Jumeirah'],
  [/\bhatta wadi hub\b/i, 'Hatta Wadi Hub, Hatta'],
  [/\bbe beach dxb\b/i, 'Be Beach DXB, Dubai Harbour'],
  [/\bcoca-cola arena\b/i, 'Coca-Cola Arena, City Walk'],
  [/\bdubai opera\b/i, 'Dubai Opera, Downtown Dubai'],
  [/\bmedia city amphitheatre\b/i, 'Dubai Media City Amphitheatre'],
  [/\bfestival bay\b/i, 'Festival Bay, Dubai Festival City'],
  [/\bemirates towers\b/i, 'Jumeirah Emirates Towers'],
  [/\bdowntown dubai\b|\bburj khalifa\b|\bdubai mall\b/i, 'Downtown Dubai'],
  [/\bdifc\b/i, 'DIFC'],
  [/\bpalm jumeirah\b|\batlantis\b/i, 'Palm Jumeirah'],
  [/\bjbr\b|\bjumeirah beach residence\b/i, 'JBR'],
  [/\bdubai marina\b/i, 'Dubai Marina'],
  [/\bbluewaters\b/i, 'Bluewaters Island'],
  [/\bmadinat jumeirah\b/i, 'Madinat Jumeirah'],
  [/\bexpo city\b/i, 'Expo City Dubai'],
  [/\bdubai festival city\b/i, 'Dubai Festival City'],
  [/\bdubai media city\b/i, 'Dubai Media City'],
  [/\bnad al sheba\b/i, 'Nad Al Sheba'],
  [/\bcity walk\b/i, 'City Walk'],
  [/\balserkal\b/i, 'Alserkal Avenue'],
  [/\bdubai harbour\b/i, 'Dubai Harbour'],
  [/\bdubai creek\b/i, 'Dubai Creek'],
  [/\bhatta\b/i, 'Hatta, Dubai'],
  [/\bbusiness bay\b/i, 'Business Bay'],
  [/\bmeydan\b/i, 'Meydan'],
  [/\bjumeirah\b/i, 'Jumeirah'],
];

function extractLogistics(rawContentXml, rawDescXml, title) {
  const linesText = decodeHtmlLines(rawContentXml || rawDescXml || '');
  const lines = linesText.split('\n').map((l) => l.trim()).filter(Boolean);
  const fullText = `${title}\n${linesText}`;

  let location = '';
  let dates = '';
  let timings = '';
  let entry = '';
  let ageNote = '';

  for (const line of lines) {
    if (!location) {
      const m = line.match(/^(?:Location|Where|Venue|Address)\s*:\s*(.+)$/i);
      if (m) location = trimLocationCleanly(m[1], 38);
    }
    if (!dates) {
      const m = line.match(/^(?:Date|Dates|When)\s*:\s*(.+)$/i);
      if (m) dates = m[1].replace(/[.;,\s]+$/, '').slice(0, 46);
    }
    if (!timings) {
      const m = line.match(/^(?:Time|Timings|Opening\s*Hours|Hours|Doors)\s*:\s*(.+)$/i);
      if (m) timings = m[1].replace(/[.;,\s]+$/, '').slice(0, 36);
    }
    if (!entry) {
      const m = line.match(/^(?:Pricing|Price|Entry|Admission|Cost)\s*:\s*(.+)$/i);
      if (m) entry = m[1].replace(/[.;,\s]+$/, '').slice(0, 36);
    }
  }

  if (!location) {
    for (const [re, label] of DUBAI_DISTRICTS) {
      if (re.test(fullText)) {
        location = label;
        break;
      }
    }
  }
  if (!location) {
    const m = fullText.match(
      /\bat\s+([A-Z][A-Za-z0-9&'’\- ]{2,38}(?:Hotel|Resort|Beach|Lounge|Club|Arena|Amphitheatre|Opera|Plaza|Mall|Hub|Saray|Towers|Park|Bay|Harbour|District|Market|Gallery|Museum|Theatre|DXB))/,
    );
    if (m) location = trimLocationCleanly(m[1], 38);
  }

  if (!dates) {
    const rangeM = fullText.match(
      /(\d{1,2}\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?:\s+\d{4})?\s*(?:to|–|-|through|until)\s*\d{1,2}\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?:\s+\d{4})?)/i,
    );
    if (rangeM) {
      dates = rangeM[1].replace(/\s+to\s+/i, ' – ').replace(/\s+/g, ' ').trim();
    } else {
      const singleM = fullText.match(
        /\b(?:on\s+)?((?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?|\d{1,2}(?:st|nd|rd|th)?\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?))\b/i,
      );
      if (singleM) dates = singleM[1].trim();
    }
  }

  if (!timings) {
    const timeM = fullText.match(
      /\b((?:daily\s+|from\s+|doors\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)\s*(?:to|–|-|until)\s*\d{1,2}(?::\d{2})?\s*(?:am|pm)|from\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)(?:\s+onwards)?|\d{2}:\d{2}\s*[–-]\s*\d{2}:\d{2})/i,
    );
    if (timeM) timings = timeM[1].replace(/\s+/g, ' ').trim();
    else if (/\bnow open\b|\bpermanent showcase\b|\bofficially opened\b/i.test(fullText)) timings = 'Now Open Daily';
    else if (/\bevening\b|\bnight\b/i.test(fullText) && dates) timings = 'Evening Showcase';
  }

  if (!entry) {
    const aedM = fullText.match(/\b((?:from\s+)?AED\s*\d[\d,]*)/i);
    if (aedM) entry = aedM[1].replace(/\s+/g, ' ').trim();
    else if (/\bfree entry\b|\bfree admission\b|\bfree,?\s+open-air\b|\bfree candlelight\b/i.test(fullText)) {
      entry = 'Free Entry';
    } else if (/\btickets?\b/i.test(fullText)) {
      entry = 'Advance Tickets';
    } else if (/\bfoodhall\b|\brestaurant\b|\bcaf[eé]\b/i.test(fullText)) {
      entry = 'Walk-ins Welcome';
    }
  }

  const ageM = fullText.match(/\b(21\+|18\+|16\+)\b/);
  if (ageM) ageNote = ageM[1];

  const isSameDay = mentionsToday(`${title} ${dates} ${timings} ${linesText.slice(0, 900)}`);
  const richness =
    (location ? 2 : 0) + (dates ? 1 : 0) + (timings ? 1 : 0) + (entry ? 1 : 0);

  return { location, dates, timings, entry, ageNote, richness, isSameDay };
}

function classifyCategory(title, desc, cats, fallback) {
  const blob = `${title} ${desc} ${cats.join(' ')}`.toLowerCase();
  if (/christmas|winter|festive|santa|nye|new year|shopping festival|dsf/.test(blob)) return 'Festive Season';
  if (/concert|live music|live band|live set|live show|gig|dj|opera|cabaret|comedy|comedian|comedienne|stand[\s-]up|festival|drone|fireworks|stage/.test(blob)) {
    return 'Live Music & Events';
  }
  if (/beach club|pool|waterfront|marina|jbr|bluewaters/.test(blob)) return 'Beach & Waterfront';
  if (/restaurant|dining|brunch|bakery|café|cafe|bistro|chef|bar|rooftop|lounge|menu|culinary|foodhall|deli|market/.test(blob)) {
    return 'Fine Dining';
  }
  if (/hotel|resort|spa|staycation|suite/.test(blob)) return 'Luxury Hospitality';
  return fallback || 'City Highlights';
}

function classifyStatus(title, desc, pubDate, logistics) {
  const blob = `${title} ${desc}`.toLowerCase();
  const ageHours = pubDate ? (Date.now() - pubDate.getTime()) / 3600000 : 48;
  if (logistics.isSameDay || /today|tonight|this weekend|happening now|live now|returns/.test(blob)) return 'happening';
  if (/opens|opening|now open|officially opened|new |launched|landed|debuts|arrives/.test(blob) || ageHours <= 36) return 'new';
  return 'upcoming';
}

function cleanTitle(rawTitle, logistics) {
  let t = String(rawTitle || '')
    .replace(/\s*[—–-]\s*and here['’]s how.*$/i, '')
    .replace(/\s+and here['’]s how.*$/i, '')
    .replace(/\s+has landed in the UAE with\s+/i, ': ')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length > 78) {
    const dashIdx = t.indexOf(' — ');
    const colonIdx = t.indexOf(': ');
    const commaIdx = t.indexOf(', featuring');
    if (dashIdx >= 22 && dashIdx <= 78) t = t.slice(0, dashIdx).trim();
    else if (colonIdx >= 28 && colonIdx <= 82) t = t.slice(0, colonIdx).trim();
    else if (commaIdx >= 22 && commaIdx <= 78) t = t.slice(0, commaIdx).trim();
  }
  if (
    logistics.location &&
    t.length <= 58 &&
    !t.toLowerCase().includes(logistics.location.split(',')[0].toLowerCase())
  ) {
    t = `${t} — ${logistics.location.split(',')[0]}`;
  }
  return t;
}

function extractCleanSummary(rawDescXml, rawContentXml, title, logistics) {
  const cleanedDesc = stripWpBoilerplate(decodeProseOnly(rawDescXml));
  const cleanedContent = stripWpBoilerplate(decodeProseOnly(rawContentXml));
  const sourceText = cleanedDesc.length >= 65 ? cleanedDesc : cleanedContent || cleanedDesc;
  if (!sourceText || sourceText.length < 40) return '';

  const rawSentences = sourceText
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.replace(/\.{2,}$/, '.').trim())
    .filter((s) => s.length >= 25);

  const normTitle = title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const SKIP_SENTENCE =
    /^(watch inside|mark your calendars|take a break|read along|click here|sign up|subscribe|give your .* an upgrade|there is no excerpt|download now|book your|tickets are available|get your tickets|key information)/i;

  const picked = [];
  let totalLen = 0;

  for (const s of rawSentences) {
    if (SKIP_SENTENCE.test(s)) continue;
    if (!/[.!]$/.test(s)) continue;
    if (s.includes('…') || s.includes('...')) continue;
    const normS = s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (normS === normTitle || normTitle.includes(normS)) continue;

    const refined = s.replace(/!+$/, '.').replace(/\.{2,}$/, '.');
    if (picked.length === 0 && refined.length <= 185) {
      picked.push(refined);
      totalLen = refined.length;
    } else if (picked.length > 0 && totalLen + 1 + refined.length <= 185) {
      picked.push(refined);
      totalLen += 1 + refined.length;
      if (picked.length >= 2) break;
    } else if (picked.length > 0) {
      break;
    }
  }

  let base = picked.join(' ').trim();
  if (!base) return '';

  const lowerBase = base.toLowerCase();
  const extras = [];
  if (logistics.location && !lowerBase.includes(logistics.location.split(',')[0].toLowerCase())) {
    extras.push(`Location: ${logistics.location}`);
  }
  const cd = compactDate(logistics.dates);
  if (cd && !lowerBase.includes(cd.toLowerCase().slice(0, 8))) {
    extras.push(`Dates: ${cd}`);
  }
  const ct = compactTiming(logistics.timings);
  if (ct && !lowerBase.includes(ct.toLowerCase())) {
    extras.push(`Timings: ${ct}`);
  }
  if (logistics.entry && !lowerBase.includes(logistics.entry.toLowerCase())) {
    const entryText =
      logistics.ageNote && !logistics.entry.includes(logistics.ageNote)
        ? `${logistics.entry} (${logistics.ageNote})`
        : logistics.entry;
    extras.push(`Entry: ${entryText}`);
  }

  if (extras.length > 0) {
    base = `${base} ${extras.join(' · ')}.`;
  }
  return base;
}

function buildDateWindow(status, logistics) {
  const d = compactDate(logistics.dates);
  const t = compactTiming(logistics.timings);
  if (logistics.isSameDay && d && t) return `Today • ${t}`;
  if (d && t && t !== 'Now Open Daily') return `${d} • ${t}`;
  if (d) return d;
  if (t) return t;
  return status === 'happening'
    ? `Today • ${dubaiDay}`
    : status === 'new'
      ? 'Now Open in Dubai'
      : 'Upcoming in Dubai';
}

function buildGuestChips(category, status, logistics) {
  const chips = [];
  const d = compactDate(logistics.dates);
  const t = compactTiming(logistics.timings);

  if (logistics.location) chips.push(logistics.location);
  if (d && t && t !== 'Now Open Daily') chips.push(`${d} • ${t}`);
  else if (t) chips.push(t);
  else if (d) chips.push(d);

  if (logistics.entry) {
    const entryChip =
      logistics.ageNote && !logistics.entry.includes(logistics.ageNote)
        ? `${logistics.entry} • ${logistics.ageNote}`
        : logistics.entry;
    chips.push(entryChip);
  }
  if (chips.length < 3 && category && !chips.includes(category)) {
    chips.push(category);
  }
  if (chips.length < 3) {
    chips.push(status === 'happening' ? 'Happening Today' : status === 'new' ? 'Now Open' : 'Upcoming');
  }
  return chips.slice(0, 3);
}

function isPolishedGuestItem(item) {
  if (!item || !item.id || !item.title || !item.summary) return false;
  const combined = `${item.title} ${item.summary}`;
  if (BLOCKED_CONTENT.test(combined)) return false;
  if (LISTICLE_OR_ROUNDUP.test(item.title)) return false;
  if (/Curated from Dubai's latest luxury dining/i.test(item.summary)) return false;
  if (/…|\.\.\./.test(item.summary)) return false;
  if (/^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday) Highlight$|^New in Dubai$|^Upcoming in Dubai$/i.test(item.dateWindow || '')) {
    return false;
  }
  if (Array.isArray(item.chips)) {
    for (const c of item.chips) {
      const lc = String(c || '').toLowerCase().trim();
      if (PUBLISHER_NAMES.has(lc) || lc === 'dubai') return false;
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
    const rawDescXml = extractRawTag(block, 'description');
    const rawContentXml = extractRawTag(block, 'content:encoded');
    const rawDesc = decodeHtml(rawDescXml);
    const rawContent = decodeHtml(rawContentXml);
    const pubRaw = extractTag(block, 'pubDate');
    const cats = extractAllTags(block, 'category');
    const pubDate = pubRaw ? new Date(pubRaw) : null;
    if (!rawTitle || !pubDate || Number.isNaN(pubDate.getTime())) continue;

    const ageDays = (Date.now() - pubDate.getTime()) / 86400000;
    if (ageDays > MAX_AGE_DAYS || ageDays < -1) continue;

    const logistics = extractLogistics(rawContentXml, rawDescXml, rawTitle);
    if (isPastSingleDate(logistics.dates)) continue;

    const title = cleanTitle(rawTitle, logistics);
    const combined = `${title} ${stripWpBoilerplate(rawDesc)} ${stripWpBoilerplate(rawContent).slice(0, 700)} ${cats.join(' ')}`;

    if (BLOCKED_CONTENT.test(combined)) continue;
    if (LISTICLE_OR_ROUNDUP.test(rawTitle) || LISTICLE_OR_ROUNDUP.test(title)) continue;
    if (OTHER_CITIES_ONLY.test(rawTitle) && !/\bdubai\b/i.test(rawTitle)) continue;
    if (!LIFESTYLE_SIGNAL.test(combined)) continue;

    if (logistics.richness < 2) continue;

    const summary = extractCleanSummary(rawDescXml, rawContentXml, title, logistics);
    if (!summary || summary.length < 40) continue;

    const category = classifyCategory(title, summary, cats, source.defaultCat);
    const status = classifyStatus(title, summary, pubDate, logistics);
    const expiresAfter = status === 'happening' ? addDaysIso(dubaiIso, 1) : addDaysIso(dubaiIso, 7);

    items.push({
      id: slugify(title),
      status,
      expiresAfter,
      category,
      dateWindow: buildDateWindow(status, logistics),
      title,
      summary,
      chips: buildGuestChips(category, status, logistics),
      _pubMs: pubDate.getTime(),
      _richness: logistics.richness,
      _sameDay: logistics.isSameDay ? 1 : 0,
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
  const syncStartedAt = new Date().toISOString();
  const syncStartMs = Date.now();
  console.log(`Syncing same-day zero-cost Dubai highlights for ${dubaiDisplay} (${dubaiIso})...`);

  const sourceDetails = await Promise.all(
    RSS_SOURCES.map(async (s) => {
      const t0 = Date.now();
      try {
        const items = await fetchRss(s);
        return { name: s.name, url: s.url, ok: true, items: items.length, durationMs: Date.now() - t0, _data: items };
      } catch (err) {
        return {
          name: s.name,
          url: s.url,
          ok: false,
          items: 0,
          durationMs: Date.now() - t0,
          error: err?.message || String(err),
          _data: [],
        };
      }
    }),
  );

  const rssCandidates = [];
  const degradedSources = [];
  for (const detail of sourceDetails) {
    if (detail.ok) {
      console.log(`  ✓ ${detail.name} (${detail.durationMs}ms): ${detail.items} logistics-complete items`);
      rssCandidates.push(...detail._data);
    } else {
      console.warn(`  ! ${detail.name} skipped (${detail.durationMs}ms): ${detail.error}`);
      degradedSources.push({ name: detail.name, url: detail.url, error: detail.error });
    }
  }
  const sourcesOk = sourceDetails.filter((d) => d.ok).length;
  const sourcesTotal = sourceDetails.length;
  const cleanSourceDetails = sourceDetails.map(({ _data, ...rest }) => rest);

  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    const rows = cleanSourceDetails.map(
      (d) => `| ${d.name} | ${d.ok ? 'OK' : 'FAIL'} | ${d.items} | ${d.durationMs}ms | ${d.error ? d.error.replace(/\|/g, '/') : '-'} |`,
    );
    const md = [
      `### RSS Source Health (${sourcesOk}/${sourcesTotal} OK, ${Date.now() - syncStartMs}ms)`,
      '',
      '| Source | Status | Items | Latency | Error |',
      '| :--- | :---: | :---: | :---: | :--- |',
      ...rows,
      '',
    ].join('\n');
    try {
      appendFileSync(summaryPath, md, 'utf8');
    } catch {}
  }

  // Maximize same-day highlights first, then logistics richness, then recency
  rssCandidates.sort(
    (a, b) => (b._sameDay - a._sameDay) || (b._richness - a._richness) || (b._pubMs - a._pubMs),
  );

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
    const { _pubMs, _richness, _sameDay, ...clean } = item;
    merged.push(clean);
  }

  if (merged.length === 0) {
    throw new Error('No active or fresh RSS highlights found — aborting without overwriting feed.json.');
  }
  const minHealthySources = Number(process.env.MIN_HEALTHY_SOURCES || 2);
  if (sourcesOk < minHealthySources) {
    throw new Error(`Only ${sourcesOk}/${sourcesTotal} RSS sources healthy (minimum ${minHealthySources}) — degraded: ${degradedSources.map((d) => `${d.name}: ${d.error}`).join('; ')}`);
  }

  const order = { happening: 0, new: 1, upcoming: 2 };
  merged.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9));

  const payload = {
    meta: {
      dateDisplay: dubaiDisplay,
      dayOfWeek: dubaiDay,
      dubaiDateIso: dubaiIso,
      updatedAt: syncStartedAt,
      statusPill: `Live ${dubaiDay} Highlights • Updated ${dubaiTime} GST`,
      ttlSeconds: 86400,
      syncHealth: {
        syncedAt: syncStartedAt,
        dubaiDateIso: dubaiIso,
        sourcesOk,
        sourcesTotal,
        degradedSources,
        totalCandidates: rssCandidates.length,
        itemsWritten: merged.length,
        durationMs: Date.now() - syncStartMs,
        sourceDetails: cleanSourceDetails,
      },
    },
    items: merged,
  };

  writeFileSync(OUT_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log(`Wrote ${merged.length} highlights (${sourcesOk}/${sourcesTotal} sources OK) to ${OUT_PATH}`);
}

run().catch((err) => {
  console.error('Daily feed sync failed:', err.message);
  process.exit(1);
});
