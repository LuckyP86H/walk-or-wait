export interface WorkerEnv {
  ASSETS?: Fetcher;
  ENVIRONMENT?: string;
  GOOGLE_MAPS_API_KEY?: string;
  TYPESAFE_API_KEY?: string;
  WALK_OR_WAIT_DEMO_MODE?: string;
  RATE_LIMIT_MAX_PER_MIN?: string;
  COMPARE_RATE_LIMITER?: RateLimit;
  PLACES_RATE_LIMITER?: RateLimit;
}

const SENSITIVE_QUERY_KEYS = new Set([
  "key",
  "api_key",
  "apikey",
  "token",
  "access_token",
  "sessiontoken",
]);

const SENSITIVE_HEADER_NAMES = new Set([
  "x-goog-api-key",
  "x-api-key",
  "authorization",
  "cookie",
  "set-cookie",
]);

/**
 * Demo mode activates whenever WALK_OR_WAIT_DEMO_MODE is "true" or no Google Maps API key is set.
 */
export function isDemoMode(env: WorkerEnv): boolean {
  if (env.WALK_OR_WAIT_DEMO_MODE?.trim().toLowerCase() === "true") {
    return true;
  }
  const apiKey = env.GOOGLE_MAPS_API_KEY?.trim();
  return !apiKey;
}

/**
 * Strips sensitive query parameters (such as ?key= or ?token=) from a URL before logging.
 */
export function redactUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    for (const paramKey of [...parsed.searchParams.keys()]) {
      if (SENSITIVE_QUERY_KEYS.has(paramKey.toLowerCase())) {
        parsed.searchParams.set(paramKey, "REDACTED");
      }
    }
    return parsed.toString();
  } catch {
    return rawUrl.replace(
      /([?&](?:key|api_key|apikey|token|access_token|sessiontoken)=)[^&\s]+/gi,
      "$1REDACTED",
    );
  }
}

/**
 * Redacts known secret values and common credential patterns from arbitrary error strings.
 */
export function redactSensitiveText(
  input: string,
  secrets: readonly (string | undefined)[] = [],
): string {
  let sanitized = input;

  for (const secret of secrets) {
    const trimmed = secret?.trim();
    if (trimmed && trimmed.length >= 4) {
      sanitized = sanitized.split(trimmed).join("[REDACTED]");
    }
  }

  sanitized = sanitized.replace(
    /([?&](?:key|api_key|apikey|token|access_token|sessiontoken)=)[^&\s"']+/gi,
    "$1REDACTED",
  );
  sanitized = sanitized.replace(
    /((?:x-goog-api-key|x-api-key|authorization)\s*[:=]\s*(?:bearer\s+)?)[^\s,"';}]+/gi,
    "$1[REDACTED]",
  );

  return sanitized;
}

/**
 * Returns a log-safe copy of HTTP headers with credential headers masked.
 */
export function redactHeaders(headers: HeadersInit | undefined): Record<string, string> {
  const safe: Record<string, string> = {};
  if (!headers) {
    return safe;
  }
  const normalized = new Headers(headers);
  normalized.forEach((value, key) => {
    safe[key] = SENSITIVE_HEADER_NAMES.has(key.toLowerCase()) ? "[REDACTED]" : value;
  });
  return safe;
}
