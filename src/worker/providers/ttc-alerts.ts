import type {
  AttributionNotice,
  FeedFreshness,
  ModeEstimate,
  ProviderResult,
  TransitAlertSeverity,
  TransitAlertSummary,
} from "../../shared/types.ts";
import { feedTimestampIso, plausibleFeedTimestampSec, readTextCapped } from "./feed-utils.ts";

export const TTC_ALERTS_TEXT_URL = "https://gtfsrt.ttc.ca/alerts/all?format=text";
export const TTC_ALERTS_TIMEOUT_MS = 2_200;
export const TTC_ALERTS_FRESH_TTL_SEC = 60;
export const TTC_ALERTS_LKG_MAX_AGE_SEC = 90;

export const TTC_OPEN_DATA_ATTRIBUTION: AttributionNotice = {
  provider: "TTC Open Data",
  text: "Service alerts from TTC GTFS-Realtime (Open Government Licence – Toronto).",
  termsUrl: "https://open.toronto.ca/open-data-licence/",
};

export interface CachedAlertsSnapshot {
  alerts: TransitAlertSummary[];
  headerTimestampSec: number;
  observedAt: string;
  fetchedAtSec: number;
}

export interface ParsedTtcAlerts {
  hasHeader: boolean;
  headerTimestampSec: number | null;
  alerts: TransitAlertSummary[];
}

export interface FetchTtcAlertsOptions {
  fetchImpl?: typeof fetch;
  now?: Date;
  bypassFreshCache?: boolean;
  url?: string;
}

let cachedLkgSnapshot: CachedAlertsSnapshot | null = null;
const inFlightTtcAlerts = new Map<string, Promise<ProviderResult<TransitAlertSummary[]>>>();

export function resetTtcAlertsCache(): void {
  cachedLkgSnapshot = null;
  inFlightTtcAlerts.clear();
}

export function getCachedTtcAlertsSnapshot(): CachedAlertsSnapshot | null {
  return cachedLkgSnapshot;
}

function unescapeTextprotoString(raw: string): string {
  return raw
    .replace(/\\n/g, " ")
    .replace(/\\r/g, " ")
    .replace(/\\t/g, " ")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, "\\")
    .replace(/\s+/g, " ")
    .trim();
}

function findMatchingBrace(text: string, openBrace: number): number {
  const tokenPattern = /["{}\\]/g;
  tokenPattern.lastIndex = openBrace + 1;
  let depth = 1;
  let inQuotes = false;

  let match = tokenPattern.exec(text);
  while (match !== null) {
    const token = match[0];
    if (inQuotes) {
      if (token === "\\") {
        tokenPattern.lastIndex = match.index + 2;
      } else if (token === '"') {
        inQuotes = false;
      }
    } else if (token === '"') {
      inQuotes = true;
    } else if (token === "{") {
      depth += 1;
    } else if (token === "}") {
      depth -= 1;
      if (depth === 0) {
        return match.index;
      }
    }
    match = tokenPattern.exec(text);
  }

  return -1;
}

/**
 * Extracts direct top-level `blockName { ... }` bodies from a textproto slice,
 * skipping quoted strings and nested braces cleanly for both single-line and multi-line inputs.
 */
function extractTopLevelBlocks(text: string, blockName: string): string[] {
  const blocks: string[] = [];
  const tokenPattern = new RegExp(`["{}\\\\]|\\b${blockName}\\s*\\{`, "g");
  let depth = 0;
  let inQuotes = false;

  let match = tokenPattern.exec(text);
  while (match !== null) {
    const token = match[0];

    if (inQuotes) {
      if (token === "\\") {
        tokenPattern.lastIndex = match.index + 2;
      } else if (token === '"') {
        inQuotes = false;
      }
      match = tokenPattern.exec(text);
      continue;
    }

    if (token === '"') {
      inQuotes = true;
    } else if (token === "{") {
      depth += 1;
    } else if (token === "}") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0) {
      const openBrace = match.index + token.length - 1;
      const endIndex = findMatchingBrace(text, openBrace);
      if (endIndex === -1) {
        break;
      }
      blocks.push(text.slice(openBrace + 1, endIndex));
      tokenPattern.lastIndex = endIndex + 1;
    } else {
      depth += 1;
    }

    match = tokenPattern.exec(text);
  }

  return blocks;
}

function extractFirstQuotedField(block: string, fieldName: string): string | null {
  const pattern = new RegExp(`\\b${fieldName}\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`);
  const match = pattern.exec(block);
  return match?.[1] !== undefined ? unescapeTextprotoString(match[1]) : null;
}

function extractAllQuotedFields(block: string, fieldName: string): string[] {
  const results: string[] = [];
  const pattern = new RegExp(`\\b${fieldName}\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`, "g");
  let match = pattern.exec(block);
  while (match !== null) {
    if (match[1] !== undefined) {
      const value = unescapeTextprotoString(match[1]);
      if (value && !results.includes(value)) {
        results.push(value);
      }
    }
    match = pattern.exec(block);
  }
  return results;
}

function mapAlertSeverity(effect: string | null, headline: string): TransitAlertSeverity {
  const normalizedEffect = effect?.toUpperCase() ?? "";
  const lowerHeadline = headline.toLowerCase();

  if (
    normalizedEffect === "NO_SERVICE" ||
    lowerHeadline.includes("no service") ||
    lowerHeadline.includes("shuttle bus") ||
    lowerHeadline.includes("station closed") ||
    lowerHeadline.includes("suspended")
  ) {
    return "severe";
  }

  if (
    normalizedEffect === "SIGNIFICANT_DELAYS" ||
    normalizedEffect === "REDUCED_SERVICE" ||
    lowerHeadline.includes("delay") ||
    lowerHeadline.includes("bypass") ||
    lowerHeadline.includes("slower than usual")
  ) {
    return "major";
  }

  if (
    normalizedEffect === "DETOUR" ||
    normalizedEffect === "MODIFIED_SERVICE" ||
    normalizedEffect === "STOP_MOVED" ||
    lowerHeadline.includes("detour") ||
    lowerHeadline.includes("divert") ||
    lowerHeadline.includes("route change")
  ) {
    return "minor";
  }

  return "info";
}

function looksLikeHtml(body: string): boolean {
  const trimmed = body.trimStart().toLowerCase();
  return (
    trimmed.startsWith("<!doctype html") ||
    trimmed.startsWith("<html") ||
    trimmed.startsWith("<head") ||
    trimmed.startsWith("<body")
  );
}

/**
 * Parses GTFS-RT textproto output from https://gtfsrt.ttc.ca/alerts/all?format=text.
 */
export function parseTtcAlertsText(rawText: string, now: Date = new Date()): ParsedTtcAlerts {
  if (looksLikeHtml(rawText)) {
    return { hasHeader: false, headerTimestampSec: null, alerts: [] };
  }

  const headerBlocks = extractTopLevelBlocks(rawText, "header");
  const headerBlock = headerBlocks[0];
  if (!headerBlock) {
    return { hasHeader: false, headerTimestampSec: null, alerts: [] };
  }

  const tsMatch = /\btimestamp\s*:\s*(\d+)/.exec(headerBlock);
  const parsedTs = tsMatch?.[1] ? Number(tsMatch[1]) : null;
  const headerTimestampSec =
    parsedTs !== null && Number.isFinite(parsedTs) && parsedTs > 0 ? parsedTs : null;
  const observedAt =
    headerTimestampSec !== null
      ? feedTimestampIso(headerTimestampSec, Math.floor(now.getTime() / 1000))
      : now.toISOString();

  const entityBlocks = extractTopLevelBlocks(rawText, "entity");
  const alerts: TransitAlertSummary[] = [];

  for (const entityBlock of entityBlocks) {
    const id = extractFirstQuotedField(entityBlock, "id");
    const alertBlock = extractTopLevelBlocks(entityBlock, "alert")[0];
    if (!id || !alertBlock) {
      continue;
    }

    const headerTextBlock = extractTopLevelBlocks(alertBlock, "header_text")[0] ?? alertBlock;
    const headline = extractFirstQuotedField(headerTextBlock, "text");
    if (!headline) {
      continue;
    }

    const effectMatch = /\beffect\s*:\s*([A-Z_]+)/.exec(alertBlock);
    const effect = effectMatch?.[1] ?? null;
    const affectedRoutes = extractAllQuotedFields(alertBlock, "route_id");

    alerts.push({
      id,
      agency: "TTC",
      severity: mapAlertSeverity(effect, headline),
      headline,
      affectedRoutes,
      observedAt,
    });
  }

  return {
    hasHeader: true,
    headerTimestampSec,
    alerts,
  };
}

/**
 * Pure Anti-Flap Last-Known-Good (LKG) snapshot selector.
 * Rejects 0-entity empty snapshots while a valid LKG snapshot exists within maxLkgAgeSec.
 */
export function selectAlertSnapshot(
  incoming: ParsedTtcAlerts,
  previous: CachedAlertsSnapshot | null,
  nowSec: number,
  maxLkgAgeSec: number = TTC_ALERTS_LKG_MAX_AGE_SEC,
): {
  snapshot: CachedAlertsSnapshot | null;
  alerts: TransitAlertSummary[];
  freshness: FeedFreshness;
  usedLkgFallback: boolean;
} {
  const incomingTs = plausibleFeedTimestampSec(incoming.headerTimestampSec, nowSec) ?? nowSec;

  if (incoming.alerts.length > 0) {
    const ageSec = Math.max(0, nowSec - incomingTs);
    const snapshot: CachedAlertsSnapshot = {
      alerts: incoming.alerts,
      headerTimestampSec: incomingTs,
      observedAt: feedTimestampIso(incomingTs, nowSec),
      fetchedAtSec: nowSec,
    };
    return {
      snapshot,
      alerts: snapshot.alerts,
      freshness: {
        status: ageSec <= TTC_ALERTS_FRESH_TTL_SEC ? "live" : "stale",
        source: "ttc_alerts",
        observedAt: snapshot.observedAt,
        ageSec,
      },
      usedLkgFallback: false,
    };
  }

  if (previous && previous.alerts.length > 0 && nowSec - previous.fetchedAtSec <= maxLkgAgeSec) {
    const ageSec = Math.max(0, nowSec - previous.headerTimestampSec);
    return {
      snapshot: previous,
      alerts: previous.alerts,
      freshness: {
        status: "stale",
        source: "ttc_alerts",
        observedAt: previous.observedAt,
        ageSec,
        degradedReason: "FEED_FLAP_LKG",
      },
      usedLkgFallback: true,
    };
  }

  const observedAt = feedTimestampIso(incomingTs, nowSec);
  const ageSec = Math.max(0, nowSec - incomingTs);
  const emptySnapshot: CachedAlertsSnapshot = {
    alerts: [],
    headerTimestampSec: incomingTs,
    observedAt,
    fetchedAtSec: nowSec,
  };
  return {
    snapshot: emptySnapshot,
    alerts: [],
    freshness: {
      status: ageSec <= TTC_ALERTS_FRESH_TTL_SEC ? "live" : "stale",
      source: "ttc_alerts",
      observedAt,
      ageSec,
    },
    usedLkgFallback: false,
  };
}

function lkgFallbackResult(
  previous: CachedAlertsSnapshot,
  nowSec: number,
  reason: "FEED_FLAP_LKG" | "FEED_TIMEOUT",
): ProviderResult<TransitAlertSummary[]> {
  return {
    ok: true,
    data: previous.alerts,
    freshness: {
      status: "stale",
      source: "ttc_alerts",
      observedAt: previous.observedAt,
      ageSec: Math.max(0, nowSec - previous.headerTimestampSec),
      degradedReason: reason,
    },
  };
}

async function performTtcAlertsFetch(
  url: string,
  fetchImpl: typeof fetch,
  now: Date,
  nowSec: number,
): Promise<ProviderResult<TransitAlertSummary[]>> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "text/plain" },
      redirect: "manual",
      signal: AbortSignal.timeout(TTC_ALERTS_TIMEOUT_MS),
    });
  } catch (error) {
    const isTimeout =
      error instanceof DOMException
        ? error.name === "TimeoutError" || error.name === "AbortError"
        : error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");

    if (
      cachedLkgSnapshot &&
      nowSec - cachedLkgSnapshot.fetchedAtSec <= TTC_ALERTS_LKG_MAX_AGE_SEC
    ) {
      return lkgFallbackResult(
        cachedLkgSnapshot,
        nowSec,
        isTimeout ? "FEED_TIMEOUT" : "FEED_FLAP_LKG",
      );
    }

    return {
      ok: false,
      code: isTimeout ? "TIMEOUT" : "UPSTREAM_ERROR",
      retryable: true,
      provider: "ttc_alerts",
      message: isTimeout ? "TTC alerts feed timed out." : "Unable to reach TTC alerts feed.",
    };
  }

  if (!response.ok) {
    if (
      cachedLkgSnapshot &&
      nowSec - cachedLkgSnapshot.fetchedAtSec <= TTC_ALERTS_LKG_MAX_AGE_SEC
    ) {
      return lkgFallbackResult(cachedLkgSnapshot, nowSec, "FEED_FLAP_LKG");
    }
    return {
      ok: false,
      code: response.status === 429 ? "RATE_LIMITED" : "UPSTREAM_ERROR",
      retryable: response.status >= 500 || response.status === 429,
      provider: "ttc_alerts",
      message: `TTC alerts feed returned HTTP ${response.status}.`,
    };
  }

  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  let bodyText: string;
  try {
    bodyText = (await readTextCapped(response)) ?? "";
    if (!bodyText) throw new Error("oversized");
  } catch {
    return {
      ok: false,
      code: "INVALID_RESPONSE",
      retryable: true,
      provider: "ttc_alerts",
      message: "Failed to read TTC alerts response body.",
    };
  }

  if (contentType.includes("text/html") || looksLikeHtml(bodyText)) {
    if (
      cachedLkgSnapshot &&
      nowSec - cachedLkgSnapshot.fetchedAtSec <= TTC_ALERTS_LKG_MAX_AGE_SEC
    ) {
      return lkgFallbackResult(cachedLkgSnapshot, nowSec, "FEED_FLAP_LKG");
    }
    return {
      ok: false,
      code: "INVALID_RESPONSE",
      retryable: false,
      provider: "ttc_alerts",
      message: "TTC alerts endpoint returned an HTML page instead of GTFS-RT data.",
    };
  }

  const parsed = parseTtcAlertsText(bodyText, now);
  if (!parsed.hasHeader) {
    if (
      cachedLkgSnapshot &&
      nowSec - cachedLkgSnapshot.fetchedAtSec <= TTC_ALERTS_LKG_MAX_AGE_SEC
    ) {
      return lkgFallbackResult(cachedLkgSnapshot, nowSec, "FEED_FLAP_LKG");
    }
    return {
      ok: false,
      code: "INVALID_RESPONSE",
      retryable: false,
      provider: "ttc_alerts",
      message: "TTC alerts payload was missing a valid GTFS-RT header.",
    };
  }

  const selected = selectAlertSnapshot(parsed, cachedLkgSnapshot, nowSec);
  if (selected.snapshot) {
    cachedLkgSnapshot = selected.snapshot;
  }

  return {
    ok: true,
    data: selected.alerts,
    freshness: selected.freshness,
  };
}

/**
 * Fetches active TTC GTFS-RT service alerts with single-flight coalescing, Anti-Flap LKG caching, and HTML-on-200 protection.
 */
export async function fetchTtcAlerts(
  options: FetchTtcAlertsOptions = {},
): Promise<ProviderResult<TransitAlertSummary[]>> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? new Date();
  const nowSec = Math.floor(now.getTime() / 1000);
  const url = options.url ?? TTC_ALERTS_TEXT_URL;

  if (
    !options.bypassFreshCache &&
    cachedLkgSnapshot &&
    nowSec - cachedLkgSnapshot.fetchedAtSec < TTC_ALERTS_FRESH_TTL_SEC
  ) {
    const ageSec = Math.max(0, nowSec - cachedLkgSnapshot.headerTimestampSec);
    return {
      ok: true,
      data: cachedLkgSnapshot.alerts,
      freshness: {
        status: ageSec <= TTC_ALERTS_FRESH_TTL_SEC ? "live" : "stale",
        source: "ttc_alerts",
        observedAt: cachedLkgSnapshot.observedAt,
        ageSec,
      },
    };
  }

  const existing = inFlightTtcAlerts.get(url);
  if (existing && !options.bypassFreshCache) {
    return existing;
  }

  const pending = performTtcAlertsFetch(url, fetchImpl, now, nowSec).finally(() => {
    if (inFlightTtcAlerts.get(url) === pending) inFlightTtcAlerts.delete(url);
  });
  inFlightTtcAlerts.set(url, pending);
  return pending;
}

function normalizeRouteToken(raw: string): string {
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/^LINE\s+/, "");
  const numericPrefix = /^(\d+)/.exec(cleaned);
  return numericPrefix?.[1] ?? cleaned;
}

/**
 * Matches TTC alerts whose affectedRoutes intersect any TTC leg on a transit estimate.
 */
export function matchAlertsForTransitEstimate(
  estimate: ModeEstimate,
  alerts: readonly TransitAlertSummary[],
): TransitAlertSummary[] {
  if (estimate.mode !== "transit" || alerts.length === 0) {
    return [];
  }

  const routeTokens = new Set<string>();
  for (const leg of estimate.legs) {
    if (leg.agency !== "TTC") {
      continue;
    }
    if (leg.lineShortName) {
      routeTokens.add(normalizeRouteToken(leg.lineShortName));
    }
    if (leg.lineName) {
      const lineMatch = /\bline\s+(\d+)\b/i.exec(leg.lineName);
      if (lineMatch?.[1]) {
        routeTokens.add(lineMatch[1]);
      }
    }
  }

  if (routeTokens.size === 0) {
    return [];
  }

  return alerts.filter((alert) =>
    alert.affectedRoutes.some((routeId) => routeTokens.has(normalizeRouteToken(routeId))),
  );
}
