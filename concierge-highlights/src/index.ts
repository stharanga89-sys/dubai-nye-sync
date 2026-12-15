interface HighlightItem {
  id: string;
  status?: 'happening' | 'upcoming' | 'new';
  expiresAfter?: string;
  category?: string;
  categoryLabel?: string;
  dateWindow?: string;
  badge?: string;
  title: string;
  summary?: string;
  description?: string;
  chips?: string[];
}

interface FeedPayload {
  meta?: {
    dateDisplay?: string;
    dayOfWeek?: string;
    statusPill?: string;
    ttlSeconds?: number;
  };
  items?: HighlightItem[];
  advisories?: HighlightItem[];
}

const KV_KEY = 'concierge_highlights_feed';
const DEFAULT_TTL_SECONDS = 86400;

function getDubaiDateIso(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai' }).format(new Date());
}

function getDubaiDisplayDate(): { dateDisplay: string; dayOfWeek: string } {
  const now = new Date();
  const dateDisplay = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dubai',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(now);
  const dayOfWeek = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dubai',
    weekday: 'long',
  }).format(now);
  return { dateDisplay, dayOfWeek };
}

function pruneExpired(payload: FeedPayload): FeedPayload {
  const dubaiToday = getDubaiDateIso();
  const liveDubai = getDubaiDisplayDate();
  const list = Array.isArray(payload.items)
    ? payload.items
    : Array.isArray(payload.advisories)
      ? payload.advisories
      : [];
  const active = list.filter((item) => !item.expiresAfter || item.expiresAfter >= dubaiToday);
  return {
    meta: {
      dateDisplay: liveDubai.dateDisplay,
      dayOfWeek: liveDubai.dayOfWeek,
      statusPill: payload.meta?.statusPill ?? 'Verified Daily',
      ttlSeconds: payload.meta?.ttlSeconds ?? DEFAULT_TTL_SECONDS,
    },
    items: active,
  };
}

async function verifyBearerToken(authHeader: string | null, expectedSecret: string | undefined): Promise<boolean> {
  if (!authHeader || !expectedSecret) return false;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;
  const encoder = new TextEncoder();
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(match[1].trim())),
    crypto.subtle.digest('SHA-256', encoder.encode(expectedSecret.trim())),
  ]);
  return crypto.subtle.timingSafeEqual(new Uint8Array(providedHash), new Uint8Array(expectedHash));
}

function jsonResponse(
  body: unknown,
  status = 200,
  cacheControl = 'no-store',
  requestId?: string,
): Response {
  const headers: Record<string, string> = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': cacheControl,
    'x-content-type-options': 'nosniff',
  };
  if (requestId) {
    headers['x-request-id'] = requestId;
  }
  return new Response(JSON.stringify(body), {
    status,
    headers,
  });
}

function withRequestId(response: Response, requestId: string): Response {
  const headers = new Headers(response.headers);
  headers.set('x-request-id', requestId);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

interface WorkerEnv extends Env {
  SYNC_TOKEN?: string;
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    const requestId = request.headers.get('x-request-id')?.trim() || crypto.randomUUID();

    try {
      if (url.pathname === '/healthz' && request.method === 'GET') {
        return jsonResponse({ ok: true, service: 'concierge-highlights', dubaiDate: getDubaiDateIso() }, 200, 'no-store', requestId);
      }

      if (url.pathname === '/readyz' && request.method === 'GET') {
        if (!env.GUEST_UPDATES) {
          return jsonResponse(
            { ok: false, status: 'not_ready', error: 'GUEST_UPDATES KV not bound' },
            503,
            'no-store',
            requestId,
          );
        }
        try {
          const probe = await env.GUEST_UPDATES.get(KV_KEY, 'text');
          return jsonResponse(
            {
              ok: true,
              status: 'ready',
              kv: 'reachable',
              hasFeed: Boolean(probe),
              dubaiDate: getDubaiDateIso(),
            },
            200,
            'no-store',
            requestId,
          );
        } catch (err) {
          return jsonResponse(
            {
              ok: false,
              status: 'not_ready',
              error: err instanceof Error ? err.message : 'KV unreachable',
            },
            503,
            'no-store',
            requestId,
          );
        }
      }

      if (url.pathname === '/api/feed' && request.method === 'GET') {
        const stored = env.GUEST_UPDATES ? await env.GUEST_UPDATES.get(KV_KEY, 'json') as FeedPayload | null : null;
        if (stored) {
          return jsonResponse(pruneExpired(stored), 200, 'public, max-age=300', requestId);
        }
        const fallbackRes = await env.ASSETS.fetch(new Request(new URL('/feed.json', url.origin)));
        if (fallbackRes.ok) {
          const fallbackData = (await fallbackRes.json()) as FeedPayload;
          return jsonResponse(pruneExpired(fallbackData), 200, 'public, max-age=300', requestId);
        }
        await fallbackRes.body?.cancel();
        return jsonResponse({ error: 'Feed unavailable' }, 503, 'no-store', requestId);
      }

      if (url.pathname === '/api/sync' && request.method === 'POST') {
        const authorized = await verifyBearerToken(request.headers.get('authorization'), env.SYNC_TOKEN);
        if (!authorized) {
          return jsonResponse({ error: 'Unauthorized' }, 401, 'no-store', requestId);
        }
        const incoming = (await request.json()) as FeedPayload;
        const list = Array.isArray(incoming.items)
          ? incoming.items
          : Array.isArray(incoming.advisories)
            ? incoming.advisories
            : null;
        if (!list || list.length === 0) {
          return jsonResponse(
            { error: 'Payload must include a non-empty items or advisories array' },
            400,
            'no-store',
            requestId,
          );
        }
        const cleaned = pruneExpired(incoming);
        const ttl = Math.max(300, Math.min(86400, cleaned.meta?.ttlSeconds ?? DEFAULT_TTL_SECONDS));
        await env.GUEST_UPDATES.put(KV_KEY, JSON.stringify(cleaned), { expirationTtl: ttl });
        console.log(JSON.stringify({ event: 'feed_synced', count: cleaned.items?.length ?? 0, ttl, requestId }));
        return jsonResponse({ ok: true, count: cleaned.items?.length ?? 0, ttlSeconds: ttl }, 200, 'no-store', requestId);
      }

      return withRequestId(await env.ASSETS.fetch(request), requestId);
    } catch (err) {
      console.error(JSON.stringify({ event: 'worker_error', path: url.pathname, requestId, message: err instanceof Error ? err.message : 'Unknown error' }));
      return jsonResponse({ error: 'Internal Server Error' }, 500, 'no-store', requestId);
    }
  },
} satisfies ExportedHandler<Env>;
