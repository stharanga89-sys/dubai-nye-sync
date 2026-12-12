#!/usr/bin/env node
/**
 * Daily Automated Dubai Concierge Highlights Generator
 * Uses Gemini API with live Google Search Grounding (zero external npm deps).
 * Writes validated JSON to concierge-highlights/public/feed.json.
 */

import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const API_KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const OUT_PATH = resolve(process.env.FEED_OUT_PATH || 'concierge-highlights/public/feed.json');

if (!API_KEY) {
  console.error('ERROR: Missing GEMINI_API_KEY environment variable.');
  process.exit(1);
}

const now = new Date();
const dubaiIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai' }).format(now);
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

const prompt = `You are a luxury five-star Dubai hotel concierge editor.
Today's exact date in Dubai (Asia/Dubai, GST) is: ${dubaiDisplay} (${dubaiIso}).

Use live Google Search to find and verify 5 to 7 fresh, guest-facing Dubai luxury lifestyle highlights for TODAY (${dubaiDisplay}), prioritizing:
1. Same-day highlights happening TODAY (${dubaiIso}) — concerts, festivals, dining events, pop-ups, and ongoing festive/seasonal tourist spots open today (with today's exact ${dubaiDay} operating hours).
2. Newly opened luxury restaurants, beach clubs, or five-star hotels from the past 7 days.
3. Top upcoming Dubai luxury lifestyle events in the next 7 days.

STRICT EXCLUSIONS:
- NEVER include weather forecasts, wind/dust/sea warnings, RTA transit advisories, road closures, or internal staff instructions.
- NEVER include expired single-day events from before ${dubaiIso}.
- Write 100% guest-facing luxury editorial copy (never say "advise guests" or mention hotel staff/desks).
- Verify exact dates, operating hours, venue names, and ticket prices from authoritative sources (Visit Dubai, official venue pages, Time Out Dubai, What's On Dubai, Platinumlist).

Return ONLY raw valid JSON (no markdown fences, no commentary) matching this exact schema:
{
  "meta": {
    "dateDisplay": "${dubaiDisplay}",
    "dayOfWeek": "${dubaiDay}",
    "statusPill": "Live ${dubaiDay} Highlights • Verified ${dubaiTime} GST",
    "ttlSeconds": 86400
  },
  "items": [
    {
      "id": "kebab-case-unique-slug",
      "status": "happening | new | upcoming",
      "expiresAfter": "YYYY-MM-DD",
      "category": "Fine Dining | Festive Season | Live Music | Culture & Music | Beach Club | Luxury Hospitality | Waterfront & Events",
      "dateWindow": "Short timing label e.g. Today Only • 12:00–21:00 or Nightly • 20:00 & 22:00",
      "title": "Crisp Headline — Venue Name",
      "summary": "1-2 concise guest-facing sentences with verified hours, pricing, and key details.",
      "chips": ["Chip 1", "Chip 2", "Chip 3"]
    }
  ]
}`;

const BLOCKED_REGEX = /\b(weather|forecast|rough seas|blowing dust|rta|road closure|traffic diversion|metro closure|tram closure|advise guests)\b/i;

function extractJson(text) {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('Model response did not contain a JSON object.');
  }
  return JSON.parse(cleaned.slice(start, end + 1));
}

function validateFeed(data) {
  if (!data || !Array.isArray(data.items) || data.items.length < 4 || data.items.length > 8) {
    throw new Error(`Expected 4-8 items, got ${data?.items?.length ?? 0}`);
  }
  const allowedStatus = new Set(['happening', 'new', 'upcoming']);
  const validItems = [];
  const seenIds = new Set();

  for (const raw of data.items) {
    const title = String(raw.title || '').trim();
    const summary = String(raw.summary || '').trim();
    const combined = `${title} ${summary}`;
    if (!title || !summary) continue;
    if (BLOCKED_REGEX.test(combined)) {
      console.warn(`Skipping blocked/non-lifestyle item: ${title}`);
      continue;
    }
    const expiresAfter = /^\d{4}-\d{2}-\d{2}$/.test(String(raw.expiresAfter || ''))
      ? String(raw.expiresAfter)
      : dubaiIso;
    if (expiresAfter < dubaiIso) {
      console.warn(`Skipping expired item (${expiresAfter}): ${title}`);
      continue;
    }
    const id = String(raw.id || title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')).slice(0, 64);
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    validItems.push({
      id,
      status: allowedStatus.has(raw.status) ? raw.status : 'happening',
      expiresAfter,
      category: String(raw.category || 'Highlights').trim(),
      dateWindow: String(raw.dateWindow || dubaiDisplay).trim(),
      title,
      summary,
      chips: Array.isArray(raw.chips)
        ? raw.chips.map((c) => String(c).trim()).filter(Boolean).slice(0, 4)
        : [],
    });
  }

  if (validItems.length < 4) {
    throw new Error(`Too few valid lifestyle items after filtering (${validItems.length}).`);
  }

  // Sort: Today (happening) & New first, Upcoming last
  const rank = { happening: 0, new: 1, upcoming: 2 };
  validItems.sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9));

  return {
    meta: {
      dateDisplay: dubaiDisplay,
      dayOfWeek: dubaiDay,
      statusPill: `Live ${dubaiDay} Highlights • Verified ${dubaiTime} GST`,
      ttlSeconds: 86400,
    },
    items: validItems.slice(0, 7),
  };
}

async function main() {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent`;
  const body = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    tools: [{ google_search: {} }],
    generationConfig: {
      temperature: 0.2,
    },
  };

  console.log(`Generating grounded Dubai highlights for ${dubaiDisplay} using ${MODEL}...`);
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': API_KEY },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API HTTP ${res.status}: ${errText.slice(0, 400)}`);
  }

  const json = await res.json();
  const parts = json?.candidates?.[0]?.content?.parts || [];
  const rawText = parts.map((p) => p.text || '').join('\n').trim();
  if (!rawText) {
    throw new Error('Empty text response from Gemini API.');
  }

  const parsed = extractJson(rawText);
  const validated = validateFeed(parsed);

  const serialized = JSON.stringify(validated, null, 2) + '\n';
  const previous = existsSync(OUT_PATH) ? readFileSync(OUT_PATH, 'utf8') : '';
  if (serialized === previous) {
    console.log('Feed unchanged.');
  } else {
    writeFileSync(OUT_PATH, serialized, 'utf8');
    console.log(`Wrote ${validated.items.length} verified highlights to ${OUT_PATH}`);
  }
}

main().catch((err) => {
  console.error('Daily feed generation failed:', err.message);
  process.exit(1);
});
