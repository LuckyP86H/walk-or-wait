import type { FeedFreshness, ModeEstimate, ProviderResult } from "../../shared/types.ts";
import { feedTimestampIso, plausibleFeedTimestampSec, readTextCapped } from "./feed-utils.ts";

export const TTC_SUBWAY_TEXT_URL = "https://gtfsrt.ttc.ca/trips/subway?format=text";
export const TTC_SUBWAY_TIMEOUT_MS = 2_200;
export const TTC_SUBWAY_FRESH_TTL_SEC = 20;
export const TTC_SUBWAY_LKG_MAX_AGE_SEC = 90;

/** TTC rapid-transit lines known to be absent from gtfsrt.ttc.ca/trips/subway. */
export const TTC_SUBWAY_OMITTED_LINES = ["5"] as const;
const TTC_SUBWAY_LINE_SET = new Set(["1", "2", "4", "5", "6"]);

export interface SubwayStopPrediction {
  stopId: string;
  stopSequence?: number;
  arrivalEpochSec?: number;
}

export interface SubwayTripSummary {
  entityId: string;
  tripId: string;
  routeId: string;
  direction?: string;
  vehicleId?: string;
  nextStops: SubwayStopPrediction[];
}

export interface TtcSubwaySnapshot {
  activeLines: string[];
  tripCount: number;
  stopUpdateCount: number;
  lineTripCounts: Record<string, number>;
  trips: SubwayTripSummary[];
  omittedLines: string[];
  limitationNote: string;
}

export interface CachedSubwaySnapshot {
  data: TtcSubwaySnapshot;
  headerTimestampSec: number;
  observedAt: string;
  fetchedAtSec: number;
}

export interface ParsedTtcSubway {
  hasHeader: boolean;
  headerTimestampSec: number | null;
  trips: SubwayTripSummary[];
  activeLines: string[];
  lineTripCounts: Record<string, number>;
  stopUpdateCount: number;
}

export interface FetchTtcSubwayOptions {
  fetchImpl?: typeof fetch;
  now?: Date;
  bypassFreshCache?: boolean;
  url?: string;
}

let cachedSubwaySnapshot: CachedSubwaySnapshot | null = null;
const inFlightTtcSubway = new Map<string, Promise<ProviderResult<TtcSubwaySnapshot>>>();

export function resetTtcSubwayCache(): void {
  cachedSubwaySnapshot = null;
  inFlightTtcSubway.clear();
}

export function getCachedTtcSubwaySnapshot(): CachedSubwaySnapshot | null {
  return cachedSubwaySnapshot;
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

function sortRouteIds(ids: Iterable<string>): string[] {
  return [...ids].sort((a, b) => {
    const numA = Number(a);
    const numB = Number(b);
    if (Number.isFinite(numA) && Number.isFinite(numB)) {
      return numA - numB;
    }
    return a.localeCompare(b);
  });
}

const TOKEN_PATTERN = /["{}\\]/g;
const HEADER_BLOCK_RE = /\bheader\s*\{/g;
const ENTITY_BLOCK_RE = /\bentity\s*\{/g;
const TRIP_BLOCK_RE = /\btrip\s*\{/g;
const VEHICLE_BLOCK_RE = /\bvehicle\s*\{/g;
const STOP_UPDATE_BLOCK_RE = /\bstop_time_update\s*\{/g;

function findMatchingBrace(text: string, openBrace: number): number {
  TOKEN_PATTERN.lastIndex = openBrace + 1;
  let depth = 1;
  let inQuotes = false;

  let match = TOKEN_PATTERN.exec(text);
  while (match !== null) {
    const token = match[0];
    if (inQuotes) {
      if (token === "\\") {
        TOKEN_PATTERN.lastIndex = match.index + 2;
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
    match = TOKEN_PATTERN.exec(text);
  }

  return -1;
}

function extractBalancedBlocks(text: string, blockPattern: RegExp): string[] {
  const blocks: string[] = [];
  blockPattern.lastIndex = 0;
  let match = blockPattern.exec(text);

  while (match !== null) {
    const openBrace = match.index + match[0].length - 1;
    const endIndex = findMatchingBrace(text, openBrace);
    if (endIndex === -1) {
      break;
    }

    blocks.push(text.slice(openBrace + 1, endIndex));
    blockPattern.lastIndex = endIndex + 1;
    match = blockPattern.exec(text);
  }

  return blocks;
}

function buildLimitationNote(activeLines: readonly string[], usedLkgFallback: boolean): string {
  const base =
    activeLines.length > 0
      ? `Live TTC subway tracking covers Lines ${activeLines.join(", ")} only; Line 5 Eglinton is not published in this feed.`
      : "Live TTC subway train tracking is currently unavailable; Line 5 Eglinton is also absent from this feed.";

  if (usedLkgFallback) {
    return `${base} Using recently cached subway snapshot after an empty feed flap.`;
  }
  return base;
}

/**
 * Parses GTFS-RT textproto output from https://gtfsrt.ttc.ca/trips/subway?format=text.
 * Fast zero-dependency scanner safe inside Cloudflare Workers Free 10 ms CPU budgets.
 */
export function parseTtcSubwayText(rawText: string): ParsedTtcSubway {
  if (looksLikeHtml(rawText)) {
    return {
      hasHeader: false,
      headerTimestampSec: null,
      trips: [],
      activeLines: [],
      lineTripCounts: {},
      stopUpdateCount: 0,
    };
  }

  const headerBlock = extractBalancedBlocks(rawText, HEADER_BLOCK_RE)[0];
  if (!headerBlock) {
    return {
      hasHeader: false,
      headerTimestampSec: null,
      trips: [],
      activeLines: [],
      lineTripCounts: {},
      stopUpdateCount: 0,
    };
  }

  const tsMatch = /\btimestamp\s*:\s*(\d+)/.exec(headerBlock);
  const parsedTs = tsMatch?.[1] ? Number(tsMatch[1]) : null;
  const headerTimestampSec =
    parsedTs !== null && Number.isFinite(parsedTs) && parsedTs > 0 ? parsedTs : null;

  const entityBlocks = extractBalancedBlocks(rawText, ENTITY_BLOCK_RE);
  const trips: SubwayTripSummary[] = [];
  const routeCountMap = new Map<string, number>();
  let stopUpdateCount = 0;

  for (const entityBlock of entityBlocks) {
    const idMatch = /\bid\s*:\s*"([^"]+)"/.exec(entityBlock);
    const tripBlock = extractBalancedBlocks(entityBlock, TRIP_BLOCK_RE)[0];
    if (!idMatch?.[1] || !tripBlock) {
      continue;
    }

    const entityId = idMatch[1];
    const tripIdMatch = /\btrip_id\s*:\s*"([^"]+)"/.exec(tripBlock);
    const routeIdMatch = /\broute_id\s*:\s*"([^"]+)"/.exec(tripBlock);
    const routeId = routeIdMatch?.[1]?.trim();
    if (!routeId) {
      continue;
    }

    routeCountMap.set(routeId, (routeCountMap.get(routeId) ?? 0) + 1);

    const vehicleBlock = extractBalancedBlocks(entityBlock, VEHICLE_BLOCK_RE)[0];
    const vehicleIdMatch = vehicleBlock ? /\bid\s*:\s*"([^"]+)"/.exec(vehicleBlock) : null;
    const direction = entityId.includes("|") ? entityId.split("|")[1]?.trim() : undefined;

    const stopBlocks = extractBalancedBlocks(entityBlock, STOP_UPDATE_BLOCK_RE);
    const nextStops: SubwayStopPrediction[] = [];
    for (const stopBlock of stopBlocks) {
      const stopIdMatch = /\bstop_id\s*:\s*"([^"]+)"/.exec(stopBlock);
      if (!stopIdMatch?.[1]) {
        continue;
      }
      const seqMatch = /\bstop_sequence\s*:\s*(\d+)/.exec(stopBlock);
      const timeMatch = /\btime\s*:\s*(\d+)/.exec(stopBlock);
      const stopSequence = seqMatch?.[1] ? Number(seqMatch[1]) : undefined;
      const arrivalEpochSec = timeMatch?.[1] ? Number(timeMatch[1]) : undefined;
      nextStops.push({
        stopId: stopIdMatch[1],
        ...(stopSequence !== undefined && Number.isFinite(stopSequence) ? { stopSequence } : {}),
        ...(arrivalEpochSec !== undefined && Number.isFinite(arrivalEpochSec)
          ? { arrivalEpochSec }
          : {}),
      });
    }
    stopUpdateCount += nextStops.length;

    trips.push({
      entityId,
      tripId: tripIdMatch?.[1] ?? entityId,
      routeId,
      ...(direction ? { direction } : {}),
      ...(vehicleIdMatch?.[1] ? { vehicleId: vehicleIdMatch[1] } : {}),
      nextStops,
    });
  }

  const activeLines = sortRouteIds(routeCountMap.keys());
  const lineTripCounts: Record<string, number> = {};
  for (const line of activeLines) {
    lineTripCounts[line] = routeCountMap.get(line) ?? 0;
  }

  return {
    hasHeader: true,
    headerTimestampSec,
    trips,
    activeLines,
    lineTripCounts,
    stopUpdateCount,
  };
}

/**
 * Pure Anti-Flap Last-Known-Good (LKG) snapshot selector for TTC subway trip updates.
 * Rejects 0-entity empty flaps when a valid LKG snapshot exists within maxLkgAgeSec (90s).
 */
export function selectSubwaySnapshot(
  incoming: ParsedTtcSubway,
  previous: CachedSubwaySnapshot | null,
  nowSec: number,
  maxLkgAgeSec: number = TTC_SUBWAY_LKG_MAX_AGE_SEC,
): {
  snapshot: CachedSubwaySnapshot | null;
  data: TtcSubwaySnapshot;
  freshness: FeedFreshness;
  usedLkgFallback: boolean;
} {
  const incomingTs = plausibleFeedTimestampSec(incoming.headerTimestampSec, nowSec) ?? nowSec;
  const monotonicTs = previous === null || incomingTs >= previous.headerTimestampSec;

  if (incoming.trips.length > 0 && monotonicTs) {
    const ageSec = Math.max(0, nowSec - incomingTs);
    const data: TtcSubwaySnapshot = {
      activeLines: incoming.activeLines,
      tripCount: incoming.trips.length,
      stopUpdateCount: incoming.stopUpdateCount,
      lineTripCounts: incoming.lineTripCounts,
      trips: incoming.trips,
      omittedLines: [...TTC_SUBWAY_OMITTED_LINES],
      limitationNote: buildLimitationNote(incoming.activeLines, false),
    };
    const snapshot: CachedSubwaySnapshot = {
      data,
      headerTimestampSec: incomingTs,
      observedAt: feedTimestampIso(incomingTs, nowSec),
      fetchedAtSec: nowSec,
    };
    return {
      snapshot,
      data,
      freshness: {
        status: ageSec <= 60 ? "live" : "stale",
        source: "ttc_gtfsrt",
        observedAt: snapshot.observedAt,
        ageSec,
      },
      usedLkgFallback: false,
    };
  }

  if (previous && previous.data.tripCount > 0 && nowSec - previous.fetchedAtSec <= maxLkgAgeSec) {
    const ageSec = Math.max(0, nowSec - previous.headerTimestampSec);
    const fallbackData: TtcSubwaySnapshot = {
      ...previous.data,
      limitationNote: buildLimitationNote(previous.data.activeLines, true),
    };
    return {
      snapshot: previous,
      data: fallbackData,
      freshness: {
        status: "stale",
        source: "ttc_gtfsrt",
        observedAt: previous.observedAt,
        ageSec,
        degradedReason: "FEED_FLAP_LKG",
      },
      usedLkgFallback: true,
    };
  }

  const observedAt = feedTimestampIso(incomingTs, nowSec);
  const emptyData: TtcSubwaySnapshot = {
    activeLines: [],
    tripCount: 0,
    stopUpdateCount: 0,
    lineTripCounts: {},
    trips: [],
    omittedLines: [...TTC_SUBWAY_OMITTED_LINES],
    limitationNote: buildLimitationNote([], false),
  };
  return {
    snapshot: null,
    data: emptyData,
    freshness: {
      status: "unavailable",
      source: "ttc_gtfsrt",
      observedAt,
      ageSec: Math.max(0, nowSec - incomingTs),
      degradedReason: "SUBWAY_NO_LIVE",
    },
    usedLkgFallback: false,
  };
}

function lkgFallbackResult(
  previous: CachedSubwaySnapshot,
  nowSec: number,
  reason: "FEED_FLAP_LKG" | "FEED_TIMEOUT",
): ProviderResult<TtcSubwaySnapshot> {
  return {
    ok: true,
    data: {
      ...previous.data,
      limitationNote: buildLimitationNote(previous.data.activeLines, true),
    },
    freshness: {
      status: "stale",
      source: "ttc_gtfsrt",
      observedAt: previous.observedAt,
      ageSec: Math.max(0, nowSec - previous.headerTimestampSec),
      degradedReason: reason,
    },
  };
}

async function performTtcSubwayFetch(
  url: string,
  fetchImpl: typeof fetch,
  nowSec: number,
): Promise<ProviderResult<TtcSubwaySnapshot>> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "text/plain" },
      redirect: "manual",
      signal: AbortSignal.timeout(TTC_SUBWAY_TIMEOUT_MS),
    });
  } catch (error) {
    const isTimeout =
      error instanceof DOMException
        ? error.name === "TimeoutError" || error.name === "AbortError"
        : error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");

    if (
      cachedSubwaySnapshot &&
      nowSec - cachedSubwaySnapshot.fetchedAtSec <= TTC_SUBWAY_LKG_MAX_AGE_SEC
    ) {
      return lkgFallbackResult(
        cachedSubwaySnapshot,
        nowSec,
        isTimeout ? "FEED_TIMEOUT" : "FEED_FLAP_LKG",
      );
    }

    return {
      ok: false,
      code: isTimeout ? "TIMEOUT" : "UPSTREAM_ERROR",
      retryable: true,
      provider: "ttc_gtfsrt",
      message: isTimeout
        ? "TTC subway live feed timed out."
        : "Unable to reach TTC subway live feed.",
    };
  }

  if (!response.ok) {
    if (
      cachedSubwaySnapshot &&
      nowSec - cachedSubwaySnapshot.fetchedAtSec <= TTC_SUBWAY_LKG_MAX_AGE_SEC
    ) {
      return lkgFallbackResult(cachedSubwaySnapshot, nowSec, "FEED_FLAP_LKG");
    }
    return {
      ok: false,
      code: response.status === 429 ? "RATE_LIMITED" : "UPSTREAM_ERROR",
      retryable: response.status >= 500 || response.status === 429,
      provider: "ttc_gtfsrt",
      message: `TTC subway live feed returned HTTP ${response.status}.`,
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
      provider: "ttc_gtfsrt",
      message: "Failed to read TTC subway live feed body.",
    };
  }

  if (contentType.includes("text/html") || looksLikeHtml(bodyText)) {
    if (
      cachedSubwaySnapshot &&
      nowSec - cachedSubwaySnapshot.fetchedAtSec <= TTC_SUBWAY_LKG_MAX_AGE_SEC
    ) {
      return lkgFallbackResult(cachedSubwaySnapshot, nowSec, "FEED_FLAP_LKG");
    }
    return {
      ok: false,
      code: "INVALID_RESPONSE",
      retryable: false,
      provider: "ttc_gtfsrt",
      message: "TTC subway endpoint returned an HTML page instead of GTFS-RT data.",
    };
  }

  const parsed = parseTtcSubwayText(bodyText);
  if (!parsed.hasHeader) {
    if (
      cachedSubwaySnapshot &&
      nowSec - cachedSubwaySnapshot.fetchedAtSec <= TTC_SUBWAY_LKG_MAX_AGE_SEC
    ) {
      return lkgFallbackResult(cachedSubwaySnapshot, nowSec, "FEED_FLAP_LKG");
    }
    return {
      ok: false,
      code: "INVALID_RESPONSE",
      retryable: false,
      provider: "ttc_gtfsrt",
      message: "TTC subway payload was missing a valid GTFS-RT header.",
    };
  }

  const selected = selectSubwaySnapshot(parsed, cachedSubwaySnapshot, nowSec);
  if (selected.snapshot) {
    cachedSubwaySnapshot = selected.snapshot;
  }

  return {
    ok: true,
    data: selected.data,
    freshness: selected.freshness,
  };
}

/**
 * Fetches live keyless TTC subway trip updates with single-flight coalescing, Anti-Flap LKG caching, and HTML-on-200 rejection.
 */
export async function fetchTtcSubway(
  options: FetchTtcSubwayOptions = {},
): Promise<ProviderResult<TtcSubwaySnapshot>> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? new Date();
  const nowSec = Math.floor(now.getTime() / 1000);
  const url = options.url ?? TTC_SUBWAY_TEXT_URL;

  if (
    !options.bypassFreshCache &&
    cachedSubwaySnapshot &&
    nowSec - cachedSubwaySnapshot.fetchedAtSec < TTC_SUBWAY_FRESH_TTL_SEC
  ) {
    const ageSec = Math.max(0, nowSec - cachedSubwaySnapshot.headerTimestampSec);
    return {
      ok: true,
      data: cachedSubwaySnapshot.data,
      freshness: {
        status: ageSec <= 60 ? "live" : "stale",
        source: "ttc_gtfsrt",
        observedAt: cachedSubwaySnapshot.observedAt,
        ageSec,
      },
    };
  }

  const existing = inFlightTtcSubway.get(url);
  if (existing && !options.bypassFreshCache) {
    return existing;
  }

  const pending = performTtcSubwayFetch(url, fetchImpl, nowSec).finally(() => {
    if (inFlightTtcSubway.get(url) === pending) inFlightTtcSubway.delete(url);
  });
  inFlightTtcSubway.set(url, pending);
  return pending;
}

/**
 * Extracts TTC rapid-transit line numbers (1, 2, 4, 5, 6) referenced by a transit estimate.
 */
export function extractTtcSubwayRouteIds(estimate: ModeEstimate): string[] {
  if (estimate.mode !== "transit") {
    return [];
  }

  const lines = new Set<string>();
  for (const leg of estimate.legs) {
    if (leg.agency !== "TTC") {
      continue;
    }

    const candidates = [leg.lineShortName, leg.lineName, leg.label].filter(
      (value): value is string => Boolean(value),
    );
    for (const candidate of candidates) {
      const direct = candidate
        .trim()
        .toUpperCase()
        .replace(/^LINE\s+/, "");
      if (TTC_SUBWAY_LINE_SET.has(direct)) {
        lines.add(direct);
        continue;
      }
      const lineMatch = /\bline\s+([12456])\b/i.exec(candidate);
      if (lineMatch?.[1]) {
        lines.add(lineMatch[1]);
      }
    }
  }

  return sortRouteIds(lines);
}
