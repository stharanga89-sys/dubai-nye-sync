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

interface SyncHealth {
  syncedAt?: string;
  dubaiDateIso?: string;
  sourcesOk?: number;
  sourcesTotal?: number;
  degradedSources?: Array<{ name: string; url?: string; error?: string }>;
  totalCandidates?: number;
  itemsWritten?: number;
  durationMs?: number;
  sourceDetails?: Array<{ name: string; ok: boolean; items: number; durationMs: number; error?: string }>;
}

interface FeedPayload {
  meta?: {
    dateDisplay?: string;
    dayOfWeek?: string;
    dubaiDateIso?: string;
    updatedAt?: string;
    statusPill?: string;
    ttlSeconds?: number;
    syncHealth?: SyncHealth;
  };
  items?: HighlightItem[];
  advisories?: HighlightItem[];
}

const KV_KEY = 'concierge_highlights_feed';
const SYNC_HEALTH_KV_KEY = 'concierge_highlights_sync_health';
const DEFAULT_TTL_SECONDS = 86400;
const METRICS_TTL_SECONDS = 172800;

const ISOLATE_METRICS = {
  startedAt: new Date().toISOString(),
  requests: 0,
  errors5xx: 0,
};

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

function computeFreshness(payload: FeedPayload | null, syncHealth: SyncHealth | null) {
  const todayGst = getDubaiDateIso();
  const lastSyncedAt = syncHealth?.syncedAt || payload?.meta?.updatedAt || null;
  const dubaiDateIso = syncHealth?.dubaiDateIso || payload?.meta?.dubaiDateIso || null;
  const parsedMs = lastSyncedAt ? Date.parse(lastSyncedAt) : NaN;
  const ageHours = Number.isFinite(parsedMs)
    ? Number(Math.max(0, (Date.now() - parsedMs) / 3600000).toFixed(2))
    : null;
  const itemCount = Array.isArray(payload?.items) ? payload.items.length : 0;
  const isTodayGst = dubaiDateIso ? dubaiDateIso === todayGst : null;
  const stale = itemCount === 0 || (ageHours !== null && ageHours > 26) || isTodayGst === false;
  return { todayGst, dubaiDateIso, lastSyncedAt, ageHours, isTodayGst, itemCount, stale };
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
      dubaiDateIso: payload.meta?.dubaiDateIso ?? dubaiToday,
      updatedAt: payload.meta?.updatedAt ?? new Date().toISOString(),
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
  startedMs?: number,
): Response {
  const headers: Record<string, string> = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': cacheControl,
    'x-content-type-options': 'nosniff',
  };
  if (requestId) {
    headers['x-request-id'] = requestId;
  }
  if (startedMs !== undefined) {
    headers['x-response-time-ms'] = String(Math.max(0, Date.now() - startedMs));
  }
  return new Response(JSON.stringify(body), {
    status,
    headers,
  });
}

function withRequestTelemetry(response: Response, requestId: string, startedMs: number): Response {
  const headers = new Headers(response.headers);
  headers.set('x-request-id', requestId);
  headers.set('x-response-time-ms', String(Math.max(0, Date.now() - startedMs)));
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function persistWorkerError(env: WorkerEnv, path: string, latencyMs: number, requestId: string, message: string) {
  if (!env.GUEST_UPDATES) return;
  const dateIso = getDubaiDateIso();
  const key = `concierge_highlights_runtime:${dateIso}`;
  try {
    const existing = (await env.GUEST_UPDATES.get(key, 'json')) as { errors5xx?: number } | null;
    await env.GUEST_UPDATES.put(
      key,
      JSON.stringify({
        dateIso,
        errors5xx: (existing?.errors5xx ?? 0) + 1,
        lastError: message.slice(0, 240),
        lastErrorPath: path.slice(0, 120),
        lastErrorRequestId: requestId.slice(0, 64),
        lastErrorLatencyMs: latencyMs,
        lastErrorAt: new Date().toISOString(),
      }),
      { expirationTtl: METRICS_TTL_SECONDS },
    );
  } catch {}
}

interface WorkerEnv extends Env {
  SYNC_TOKEN?: string;
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx?: ExecutionContext): Promise<Response> {
    const startedMs = Date.now();
    const url = new URL(request.url);
    const requestId = request.headers.get('x-request-id')?.trim() || crypto.randomUUID();
    ISOLATE_METRICS.requests += 1;

    try {
      if (url.pathname === '/healthz' && request.method === 'GET') {
        return jsonResponse({ ok: true, service: 'concierge-highlights', dubaiDate: getDubaiDateIso() }, 200, 'no-store', requestId, startedMs);
      }

      if (url.pathname === '/readyz' && request.method === 'GET') {
        if (!env.GUEST_UPDATES) {
          return jsonResponse(
            { ok: false, status: 'not_ready', error: 'GUEST_UPDATES KV not bound' },
            503,
            'no-store',
            requestId,
            startedMs,
          );
        }
        try {
          const todayGst = getDubaiDateIso();
          const [stored, syncHealth, runtimeRaw] = await Promise.all([
            env.GUEST_UPDATES.get(KV_KEY, 'json') as Promise<FeedPayload | null>,
            env.GUEST_UPDATES.get(SYNC_HEALTH_KV_KEY, 'json').catch(() => null) as Promise<SyncHealth | null>,
            env.GUEST_UPDATES.get(`concierge_highlights_runtime:${todayGst}`, 'json').catch(() => null) as Promise<{
              errors5xx?: number;
              lastError?: string;
              lastErrorPath?: string;
              lastErrorAt?: string;
            } | null>,
          ]);
          const freshness = computeFreshness(stored, syncHealth);
          return jsonResponse(
            {
              ok: true,
              status: 'ready',
              kv: 'reachable',
              hasFeed: Boolean(stored),
              dubaiDate: todayGst,
              freshness,
              ...(syncHealth ? { syncHealth } : {}),
              runtime: {
                dateIso: todayGst,
                errors5xx: runtimeRaw?.errors5xx ?? 0,
                lastError: runtimeRaw?.lastError ?? null,
                lastErrorPath: runtimeRaw?.lastErrorPath ?? null,
                lastErrorAt: runtimeRaw?.lastErrorAt ?? null,
                isolateRequests: ISOLATE_METRICS.requests,
                isolateErrors5xx: ISOLATE_METRICS.errors5xx,
                isolateStartedAt: ISOLATE_METRICS.startedAt,
              },
            },
            200,
            'no-store',
            requestId,
            startedMs,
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
            startedMs,
          );
        }
      }

      if (url.pathname === '/api/feed' && request.method === 'GET') {
        const stored = env.GUEST_UPDATES ? await env.GUEST_UPDATES.get(KV_KEY, 'json') as FeedPayload | null : null;
        if (stored) {
          return jsonResponse(pruneExpired(stored), 200, 'public, max-age=300', requestId, startedMs);
        }
        const fallbackRes = await env.ASSETS.fetch(new Request(new URL('/feed.json', url.origin)));
        if (fallbackRes.ok) {
          const fallbackData = (await fallbackRes.json()) as FeedPayload;
          return jsonResponse(pruneExpired(fallbackData), 200, 'public, max-age=300', requestId, startedMs);
        }
        await fallbackRes.body?.cancel();
        return jsonResponse({ error: 'Feed unavailable' }, 503, 'no-store', requestId, startedMs);
      }

      if (url.pathname === '/api/sync' && request.method === 'POST') {
        const authorized = await verifyBearerToken(request.headers.get('authorization'), env.SYNC_TOKEN);
        if (!authorized) {
          return jsonResponse({ error: 'Unauthorized' }, 401, 'no-store', requestId, startedMs);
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
            startedMs,
          );
        }
        const cleaned = pruneExpired(incoming);
        const ttl = Math.max(300, Math.min(86400, cleaned.meta?.ttlSeconds ?? DEFAULT_TTL_SECONDS));
        const syncHealth: SyncHealth = {
          ...(incoming.meta?.syncHealth ?? {}),
          syncedAt: incoming.meta?.syncHealth?.syncedAt ?? new Date().toISOString(),
          dubaiDateIso: incoming.meta?.syncHealth?.dubaiDateIso ?? getDubaiDateIso(),
          itemsWritten: cleaned.items?.length ?? 0,
        };
        await Promise.all([
          env.GUEST_UPDATES.put(KV_KEY, JSON.stringify(cleaned), { expirationTtl: ttl }),
          env.GUEST_UPDATES.put(SYNC_HEALTH_KV_KEY, JSON.stringify(syncHealth), { expirationTtl: METRICS_TTL_SECONDS }),
        ]);
        console.log(JSON.stringify({
          event: 'feed_synced',
          count: cleaned.items?.length ?? 0,
          ttl,
          sourcesOk: syncHealth.sourcesOk ?? null,
          sourcesTotal: syncHealth.sourcesTotal ?? null,
          requestId,
          latencyMs: Date.now() - startedMs,
        }));
        return jsonResponse({ ok: true, count: cleaned.items?.length ?? 0, ttlSeconds: ttl }, 200, 'no-store', requestId, startedMs);
      }

      return withRequestTelemetry(await env.ASSETS.fetch(request), requestId, startedMs);
    } catch (err) {
      const latencyMs = Date.now() - startedMs;
      const message = err instanceof Error ? err.message : 'Unknown error';
      ISOLATE_METRICS.errors5xx += 1;
      console.error(JSON.stringify({ event: 'worker_error', path: url.pathname, requestId, latencyMs, message }));
      const task = persistWorkerError(env, url.pathname, latencyMs, requestId, message);
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(task);
      else task.catch(() => {});
      return jsonResponse({ error: 'Internal Server Error' }, 500, 'no-store', requestId, startedMs);
    }
  },
} satisfies ExportedHandler<Env>;
