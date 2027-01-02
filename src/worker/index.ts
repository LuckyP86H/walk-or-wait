import { type Context, Hono } from "hono";
import {
  autocompleteRequestSchema,
  compareRequestSchema,
  formatZodApiError,
  isWithinGtaBounds,
  resolvePlaceRequestSchema,
} from "../shared/schemas.ts";
import type {
  AlertJudgment,
  ApiError,
  AutocompleteResponse,
  ResolvePlaceResponse,
} from "../shared/types.ts";
import { isDemoMode, redactSensitiveText, type WorkerEnv } from "./env.ts";
import { resolveDemoPlace, searchDemoPlaces } from "./providers/demo-fixtures.ts";
import { fetchGoogleAutocomplete, fetchGooglePlaceDetails } from "./providers/google-maps.ts";
import { executeCompare } from "./services/compare.ts";
import { executeTransitStatus, executeTtcStatus } from "./services/ttc-status.ts";

export type { WorkerEnv } from "./env.ts";

const RATE_WINDOW_MS = 60_000;
// Per-route budgets: /api/compare fans out to several paid Google calls, so it
// gets a much smaller budget than places autocomplete/resolve (one call each).
const DEFAULT_COMPARE_MAX_PER_MINUTE = 20;
const DEFAULT_PLACES_MAX_PER_MINUTE = 60;
const rateBuckets = new Map<string, number[]>();

export function resetRateLimiter(): void {
  rateBuckets.clear();
}

function checkRateLimit(clientKey: string, maxPerMinute: number, nowMs: number): number | null {
  if (maxPerMinute <= 0) {
    return null;
  }
  const cutoff = nowMs - RATE_WINDOW_MS;
  if (rateBuckets.size > 1000) {
    for (const [key, stamps] of rateBuckets) {
      if (stamps.every((timestamp) => timestamp <= cutoff)) rateBuckets.delete(key);
    }
  }
  const recent = (rateBuckets.get(clientKey) ?? []).filter((timestamp) => timestamp > cutoff);
  if (recent.length >= maxPerMinute) {
    const oldest = recent[0] ?? nowMs;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_WINDOW_MS - nowMs) / 1000));
    rateBuckets.set(clientKey, recent);
    return retryAfterSec;
  }
  recent.push(nowMs);
  rateBuckets.set(clientKey, recent);
  return null;
}

function resolveClientKey(c: Context<{ Bindings: WorkerEnv }>): string {
  const cfIp = c.req.header("cf-connecting-ip")?.trim();
  if (cfIp) {
    return cfIp;
  }
  const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) {
    return forwarded;
  }
  return "local-client";
}

const HTML_CSP_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "font-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join("; ");

const PERMISSIONS_POLICY = "geolocation=(self), camera=(), microphone=()";

function applySecurityHeaders(c: Context<{ Bindings: WorkerEnv }>, isApi = true): void {
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("X-Frame-Options", "DENY");
  c.header("Permissions-Policy", PERMISSIONS_POLICY);
  if (isApi) {
    c.header("Cache-Control", "no-store");
  }
}

function emitStructuredLog(entry: {
  requestId: string;
  route: string;
  status: number;
  durationMs: number;
  demoMode: boolean;
  degradedCount: number;
  errorCode?: string;
  jevKeyConfigured?: boolean;
  jevOutcome?: AlertJudgment["status"] | "disabled_in_demo" | "routes_unavailable";
}): void {
  console.info(JSON.stringify(entry));
}

async function parseJsonBody(
  c: Context<{ Bindings: WorkerEnv }>,
  requestId: string,
): Promise<{ ok: true; data: unknown } | { ok: false; error: ApiError }> {
  try {
    const contentType = c.req.header("content-type") ?? "";
    if (!contentType.toLowerCase().includes("application/json")) throw new Error("content-type");
    const text = await c.req.text();
    if (text.length > 16_384) throw new Error("body too large");
    const data: unknown = JSON.parse(text);
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "Request body must be valid JSON.",
        retryable: false,
        requestId,
      },
    };
  }
}

export const app = new Hono<{ Bindings: WorkerEnv }>();

app.use("/api/*", async (c, next) => {
  applySecurityHeaders(c);
  if (c.req.method === "POST") {
    const origin = c.req.header("origin");
    let originHost: string | null = null;
    try {
      originHost = origin ? new URL(origin).host : null;
    } catch {
      originHost = "invalid";
    }
    if (origin && originHost !== new URL(c.req.url).host) {
      return c.json(
        {
          code: "FORBIDDEN",
          message: "Cross-origin requests are not allowed.",
          retryable: false,
          requestId: crypto.randomUUID(),
        },
        403,
      );
    }
  }

  if (c.req.path !== "/api/health") {
    const isCompare = c.req.path === "/api/compare";
    const limiter = isCompare ? c.env.COMPARE_RATE_LIMITER : c.env.PLACES_RATE_LIMITER;
    let retryAfterSec: number | null = null;
    if (limiter) {
      // Cloudflare rate-limit binding: shared across isolates, unlike the
      // in-memory fallback below which only sees one isolate's traffic.
      const { success } = await limiter.limit({ key: resolveClientKey(c) });
      if (!success) retryAfterSec = 60;
    } else {
      const configuredMax = Number(c.env.RATE_LIMIT_MAX_PER_MIN);
      const maxPerMinute =
        Number.isFinite(configuredMax) && configuredMax > 0
          ? configuredMax
          : isCompare
            ? DEFAULT_COMPARE_MAX_PER_MINUTE
            : DEFAULT_PLACES_MAX_PER_MINUTE;
      retryAfterSec = checkRateLimit(
        `${isCompare ? "compare" : "places"}:${resolveClientKey(c)}`,
        maxPerMinute,
        Date.now(),
      );
    }
    if (retryAfterSec !== null) {
      const requestId = crypto.randomUUID();
      c.header("Retry-After", String(retryAfterSec));
      const error: ApiError = {
        code: "RATE_LIMITED",
        message: "Too many requests. Please wait a moment before trying again.",
        retryable: true,
        requestId,
        retryAfterSec,
      };
      return c.json(error, 429);
    }
  }

  await next();
  applySecurityHeaders(c);
});

app.get("/api/health", (c) => {
  const demoMode = isDemoMode(c.env);
  return c.json({
    ok: true,
    service: "walk-or-wait",
    mode: demoMode ? "demo" : "live",
    jev: demoMode
      ? "disabled_in_demo"
      : c.env.TYPESAFE_API_KEY?.trim()
        ? "configured"
        : "not_configured",
    demoMode,
    environment: c.env.ENVIRONMENT ?? "development",
    timestamp: new Date().toISOString(),
  });
});

app.get("/api/ttc/status", async (c) => {
  const startedAt = Date.now();
  const requestId = crypto.randomUUID();
  const demoMode = isDemoMode(c.env);

  const outcome = await executeTtcStatus(requestId);
  if (!outcome.ok) {
    if (outcome.error.retryAfterSec) {
      c.header("Retry-After", String(outcome.error.retryAfterSec));
    }
    emitStructuredLog({
      requestId,
      route: "/api/ttc/status",
      status: outcome.status,
      durationMs: Date.now() - startedAt,
      demoMode,
      degradedCount: 1,
      errorCode: outcome.error.code,
    });
    return c.json(outcome.error, outcome.status);
  }

  emitStructuredLog({
    requestId,
    route: "/api/ttc/status",
    status: 200,
    durationMs: Date.now() - startedAt,
    demoMode,
    degradedCount: outcome.response.liveTtcStatus.freshness.status === "live" ? 0 : 1,
  });
  return c.json(outcome.response, 200);
});

app.get("/api/transit/status", async (c) => {
  const startedAt = Date.now();
  const requestId = crypto.randomUUID();
  const demoMode = isDemoMode(c.env);

  const outcome = await executeTransitStatus(requestId);
  if (!outcome.ok) {
    if (outcome.error.retryAfterSec) {
      c.header("Retry-After", String(outcome.error.retryAfterSec));
    }
    emitStructuredLog({
      requestId,
      route: "/api/transit/status",
      status: outcome.status,
      durationMs: Date.now() - startedAt,
      demoMode,
      degradedCount: 1,
      errorCode: outcome.error.code,
    });
    return c.json(outcome.error, outcome.status);
  }

  const degradedFeeds = [
    outcome.response.agencies.ttc.alertsFreshness.status !== "live",
    outcome.response.agencies.ttc.subway.freshness.status !== "live",
    outcome.response.agencies.yrtViva.freshness.status !== "live",
  ].filter(Boolean).length;

  emitStructuredLog({
    requestId,
    route: "/api/transit/status",
    status: 200,
    durationMs: Date.now() - startedAt,
    demoMode,
    degradedCount: degradedFeeds,
  });
  return c.json(outcome.response, 200);
});

app.post("/api/places/autocomplete", async (c) => {
  const startedAt = Date.now();
  const requestId = crypto.randomUUID();
  const demoMode = isDemoMode(c.env);

  const parsedJson = await parseJsonBody(c, requestId);
  if (!parsedJson.ok) {
    emitStructuredLog({
      requestId,
      route: "/api/places/autocomplete",
      status: 400,
      durationMs: Date.now() - startedAt,
      demoMode,
      degradedCount: 0,
      errorCode: parsedJson.error.code,
    });
    return c.json(parsedJson.error, 400);
  }

  const validated = autocompleteRequestSchema.safeParse(parsedJson.data);
  if (!validated.success) {
    const apiError = formatZodApiError(validated.error, requestId);
    emitStructuredLog({
      requestId,
      route: "/api/places/autocomplete",
      status: 400,
      durationMs: Date.now() - startedAt,
      demoMode,
      degradedCount: 0,
      errorCode: apiError.code,
    });
    return c.json(apiError, 400);
  }

  if (demoMode) {
    const payload: AutocompleteResponse = {
      suggestions: searchDemoPlaces(validated.data.query),
      demoMode: true,
    };
    emitStructuredLog({
      requestId,
      route: "/api/places/autocomplete",
      status: 200,
      durationMs: Date.now() - startedAt,
      demoMode: true,
      degradedCount: 0,
    });
    return c.json(payload, 200);
  }

  const apiKey = c.env.GOOGLE_MAPS_API_KEY?.trim() ?? "";
  const result = await fetchGoogleAutocomplete(validated.data, apiKey);
  if (!result.ok) {
    const status = result.code === "RATE_LIMITED" ? 429 : 503;
    const error: ApiError = {
      code: result.code === "RATE_LIMITED" ? "RATE_LIMITED" : "UPSTREAMS_UNAVAILABLE",
      message:
        result.code === "RATE_LIMITED"
          ? "Place search is temporarily rate-limited. Please try again shortly."
          : "Place search is temporarily unavailable. Please try again shortly.",
      retryable: result.retryable,
      requestId,
      ...(status === 429 ? { retryAfterSec: 15 } : {}),
    };
    emitStructuredLog({
      requestId,
      route: "/api/places/autocomplete",
      status,
      durationMs: Date.now() - startedAt,
      demoMode: false,
      degradedCount: 1,
      errorCode: error.code,
    });
    return c.json(error, status);
  }

  const payload: AutocompleteResponse = {
    suggestions: result.data,
    demoMode: false,
  };
  emitStructuredLog({
    requestId,
    route: "/api/places/autocomplete",
    status: 200,
    durationMs: Date.now() - startedAt,
    demoMode: false,
    degradedCount: 0,
  });
  return c.json(payload, 200);
});

app.post("/api/places/resolve", async (c) => {
  const startedAt = Date.now();
  const requestId = crypto.randomUUID();
  const demoMode = isDemoMode(c.env);

  const parsedJson = await parseJsonBody(c, requestId);
  if (!parsedJson.ok) {
    emitStructuredLog({
      requestId,
      route: "/api/places/resolve",
      status: 400,
      durationMs: Date.now() - startedAt,
      demoMode,
      degradedCount: 0,
      errorCode: parsedJson.error.code,
    });
    return c.json(parsedJson.error, 400);
  }

  const validated = resolvePlaceRequestSchema.safeParse(parsedJson.data);
  if (!validated.success) {
    const apiError = formatZodApiError(validated.error, requestId);
    emitStructuredLog({
      requestId,
      route: "/api/places/resolve",
      status: 400,
      durationMs: Date.now() - startedAt,
      demoMode,
      degradedCount: 0,
      errorCode: apiError.code,
    });
    return c.json(apiError, 400);
  }

  if (demoMode) {
    const place = resolveDemoPlace(validated.data.placeId);
    if (!place) {
      const notFound: ApiError = {
        code: "PLACE_NOT_FOUND",
        message: "Selected location could not be found.",
        retryable: false,
        requestId,
      };
      emitStructuredLog({
        requestId,
        route: "/api/places/resolve",
        status: 404,
        durationMs: Date.now() - startedAt,
        demoMode: true,
        degradedCount: 0,
        errorCode: notFound.code,
      });
      return c.json(notFound, 404);
    }

    const payload: ResolvePlaceResponse = { place, demoMode: true };
    emitStructuredLog({
      requestId,
      route: "/api/places/resolve",
      status: 200,
      durationMs: Date.now() - startedAt,
      demoMode: true,
      degradedCount: 0,
    });
    return c.json(payload, 200);
  }

  const apiKey = c.env.GOOGLE_MAPS_API_KEY?.trim() ?? "";
  const result = await fetchGooglePlaceDetails(validated.data, apiKey);
  if (!result.ok) {
    const status = result.code === "NO_SERVICE" ? 404 : result.code === "RATE_LIMITED" ? 429 : 503;
    const error: ApiError = {
      code:
        status === 404
          ? "PLACE_NOT_FOUND"
          : status === 429
            ? "RATE_LIMITED"
            : "UPSTREAMS_UNAVAILABLE",
      message:
        status === 404
          ? "Selected location could not be found."
          : "Unable to resolve this location right now. Please try again.",
      retryable: result.retryable,
      requestId,
    };
    emitStructuredLog({
      requestId,
      route: "/api/places/resolve",
      status,
      durationMs: Date.now() - startedAt,
      demoMode: false,
      degradedCount: status === 404 ? 0 : 1,
      errorCode: error.code,
    });
    return c.json(error, status);
  }

  if (!isWithinGtaBounds(result.data.coords)) {
    const outOfArea: ApiError = {
      code: "OUT_OF_SERVICE_AREA",
      message: "Location must be within the Greater Toronto Area (GTA).",
      retryable: false,
      requestId,
    };
    emitStructuredLog({
      requestId,
      route: "/api/places/resolve",
      status: 400,
      durationMs: Date.now() - startedAt,
      demoMode: false,
      degradedCount: 0,
      errorCode: outOfArea.code,
    });
    return c.json(outOfArea, 400);
  }

  const payload: ResolvePlaceResponse = { place: result.data, demoMode: false };
  emitStructuredLog({
    requestId,
    route: "/api/places/resolve",
    status: 200,
    durationMs: Date.now() - startedAt,
    demoMode: false,
    degradedCount: 0,
  });
  return c.json(payload, 200);
});

app.post("/api/compare", async (c) => {
  const startedAt = Date.now();
  const requestId = crypto.randomUUID();
  const demoMode = isDemoMode(c.env);

  const parsedJson = await parseJsonBody(c, requestId);
  if (!parsedJson.ok) {
    emitStructuredLog({
      requestId,
      route: "/api/compare",
      status: 400,
      durationMs: Date.now() - startedAt,
      demoMode,
      degradedCount: 0,
      errorCode: parsedJson.error.code,
    });
    return c.json(parsedJson.error, 400);
  }

  const validated = compareRequestSchema.safeParse(parsedJson.data);
  if (!validated.success) {
    const apiError = formatZodApiError(validated.error, requestId);
    emitStructuredLog({
      requestId,
      route: "/api/compare",
      status: 400,
      durationMs: Date.now() - startedAt,
      demoMode,
      degradedCount: 0,
      errorCode: apiError.code,
    });
    return c.json(apiError, 400);
  }

  const outcome = await executeCompare(validated.data, c.env, requestId);
  const jevKeyConfigured = Boolean(c.env.TYPESAFE_API_KEY?.trim());
  if (!outcome.ok) {
    if (outcome.error.retryAfterSec) {
      c.header("Retry-After", String(outcome.error.retryAfterSec));
    }
    emitStructuredLog({
      requestId,
      route: "/api/compare",
      status: outcome.status,
      durationMs: Date.now() - startedAt,
      demoMode,
      degradedCount: 1,
      errorCode: outcome.error.code,
      jevKeyConfigured,
      jevOutcome: "routes_unavailable",
    });
    return c.json(outcome.error, outcome.status);
  }

  emitStructuredLog({
    requestId,
    route: "/api/compare",
    status: 200,
    durationMs: Date.now() - startedAt,
    demoMode: outcome.response.demoMode,
    degradedCount:
      outcome.response.degradedNotices.length +
      Number(outcome.response.recommendation.alertJudgment?.status === "unavailable"),
    jevKeyConfigured,
    jevOutcome: outcome.response.recommendation.alertJudgment?.status ?? "disabled_in_demo",
  });
  return c.json(outcome.response, 200);
});

app.all("/api/*", (c) => {
  const error: ApiError = {
    code: "VALIDATION_ERROR",
    message: "API route not found.",
    retryable: false,
    requestId: crypto.randomUUID(),
  };
  return c.json(error, 404);
});

app.onError((error, c) => {
  const requestId = crypto.randomUUID();
  const safeMessage = redactSensitiveText(error.message, [
    c.env.GOOGLE_MAPS_API_KEY,
    c.env.TYPESAFE_API_KEY,
  ]);
  applySecurityHeaders(c);
  emitStructuredLog({
    requestId,
    route: c.req.path,
    status: 500,
    durationMs: 0,
    demoMode: isDemoMode(c.env),
    degradedCount: 1,
    errorCode: `INTERNAL_ERROR:${safeMessage.slice(0, 80)}`,
  });
  const apiError: ApiError = {
    code: "INTERNAL_ERROR",
    message: "An unexpected server error occurred. Please try again.",
    retryable: true,
    requestId,
  };
  return c.json(apiError, 500);
});

app.all("*", async (c) => {
  if (c.env.ASSETS) {
    const assetResponse = await c.env.ASSETS.fetch(c.req.raw);
    const headers = new Headers(assetResponse.headers);
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
    headers.set("X-Frame-Options", "DENY");
    headers.set("Permissions-Policy", PERMISSIONS_POLICY);
    const contentType = headers.get("content-type")?.toLowerCase() ?? "";
    if (contentType.includes("text/html")) {
      headers.set("Content-Security-Policy", HTML_CSP_POLICY);
    }
    return new Response(assetResponse.body, {
      status: assetResponse.status,
      statusText: assetResponse.statusText,
      headers,
    });
  }
  applySecurityHeaders(c, false);
  return c.text("Not Found", 404);
});

export default app;
