import type {
  AttributionNotice,
  FeedFreshness,
  ModeEstimate,
  ProviderResult,
  TransitAlertSeverity,
  TransitAlertSummary,
} from "../../shared/types.ts";
import { feedTimestampIso, plausibleFeedTimestampSec, readBodyCapped } from "./feed-utils.ts";

export const YRT_ALERTS_PROTO_URL = "https://rtu.york.ca/gtfsrealtime/ServiceAlerts";
export const YRT_ALERTS_TIMEOUT_MS = 2_200;
export const YRT_ALERTS_FRESH_TTL_SEC = 60;
export const YRT_ALERTS_LKG_MAX_AGE_SEC = 90;

export const YRT_VIVA_ATTRIBUTION: AttributionNotice = {
  provider: "YRT / VIVA",
  text: "Service alerts from York Region Transit / VIVA GTFS-Realtime (YRT Open Data Licence).",
  termsUrl: "https://www.yrt.ca/about-yrt/open-data/",
};

const VIVA_NUMERIC_PREFIXES = ["601", "602", "603", "604", "605", "606", "607"] as const;

const VIVA_COLOR_TO_ROUTE: Record<string, string> = {
  "VIVA BLUE": "601",
  BLUE: "601",
  "VIVA GREEN": "602",
  GREEN: "602",
  "VIVA PURPLE": "603",
  PURPLE: "603",
  "VIVA PINK": "604",
  PINK: "604",
  "VIVA ORANGE": "605",
  ORANGE: "605",
  "VIVA YELLOW": "607",
  YELLOW: "607",
};

const UTF8_DECODER = new TextDecoder();

export interface CachedYrtAlertsSnapshot {
  alerts: TransitAlertSummary[];
  headerTimestampSec: number;
  observedAt: string;
  fetchedAtSec: number;
}

export interface ParsedBinaryAlerts {
  hasHeader: boolean;
  headerTimestampSec: number | null;
  alerts: TransitAlertSummary[];
}

export interface FetchYrtAlertsOptions {
  fetchImpl?: typeof fetch;
  now?: Date;
  bypassFreshCache?: boolean;
  url?: string;
}

let cachedYrtSnapshot: CachedYrtAlertsSnapshot | null = null;
const inFlightYrtAlerts = new Map<string, Promise<ProviderResult<TransitAlertSummary[]>>>();

export function resetYrtAlertsCache(): void {
  cachedYrtSnapshot = null;
  inFlightYrtAlerts.clear();
}

export function getCachedYrtAlertsSnapshot(): CachedYrtAlertsSnapshot | null {
  return cachedYrtSnapshot;
}

function readVarint(buf: Uint8Array, start: number, end: number): [number, number] | null {
  let result = 0;
  let multiplier = 1;
  let index = start;

  while (index < end && index - start < 10) {
    const byte = buf[index];
    if (byte === undefined) {
      return null;
    }
    index += 1;
    result += (byte & 0x7f) * multiplier;
    if ((byte & 0x80) === 0) {
      return [result, index];
    }
    multiplier *= 128;
  }

  return null;
}

function skipWireField(buf: Uint8Array, pos: number, end: number, wireType: number): number | null {
  if (wireType === 0) {
    const parsed = readVarint(buf, pos, end);
    return parsed ? parsed[1] : null;
  }
  if (wireType === 1) {
    return pos + 8 <= end ? pos + 8 : null;
  }
  if (wireType === 2) {
    const lenVarint = readVarint(buf, pos, end);
    if (!lenVarint) {
      return null;
    }
    const [len, dataStart] = lenVarint;
    return len >= 0 && dataStart + len <= end ? dataStart + len : null;
  }
  if (wireType === 5) {
    return pos + 4 <= end ? pos + 4 : null;
  }
  return null;
}

function looksLikeHtmlBytes(bytes: Uint8Array): boolean {
  const sampleLen = Math.min(bytes.byteLength, 64);
  if (sampleLen === 0) {
    return false;
  }
  const head = UTF8_DECODER.decode(bytes.subarray(0, sampleLen)).trimStart().toLowerCase();
  return (
    head.startsWith("<!doctype html") ||
    head.startsWith("<html") ||
    head.startsWith("<head") ||
    head.startsWith("<body")
  );
}

function decodeTranslatedString(buf: Uint8Array, start: number, end: number): string | null {
  let fallback: string | null = null;
  let pos = start;

  while (pos < end) {
    const tagVarint = readVarint(buf, pos, end);
    if (!tagVarint) {
      return fallback;
    }
    const [tag, afterTag] = tagVarint;
    const fieldNumber = Math.floor(tag / 8);
    const wireType = tag & 7;

    if (fieldNumber === 1 && wireType === 2) {
      const lenVarint = readVarint(buf, afterTag, end);
      if (!lenVarint) {
        return fallback;
      }
      const [len, tStart] = lenVarint;
      const tEnd = tStart + len;
      if (tEnd > end) {
        return fallback;
      }

      let text: string | null = null;
      let language = "";
      let tPos = tStart;
      while (tPos < tEnd) {
        const innerTag = readVarint(buf, tPos, tEnd);
        if (!innerTag) {
          break;
        }
        const [iTag, iAfter] = innerTag;
        const iField = Math.floor(iTag / 8);
        const iWire = iTag & 7;
        if ((iField === 1 || iField === 2) && iWire === 2) {
          const iLen = readVarint(buf, iAfter, tEnd);
          if (!iLen) {
            break;
          }
          const [sLen, sStart] = iLen;
          if (sStart + sLen > tEnd) {
            break;
          }
          const strVal = UTF8_DECODER.decode(buf.subarray(sStart, sStart + sLen))
            .replace(/\s+/g, " ")
            .trim();
          if (iField === 1 && strVal) {
            text = strVal;
          } else if (iField === 2) {
            language = strVal.toLowerCase();
          }
          tPos = sStart + sLen;
        } else {
          const next = skipWireField(buf, iAfter, tEnd, iWire);
          if (next === null) {
            break;
          }
          tPos = next;
        }
      }

      if (text) {
        if (language === "en" || language.startsWith("en-")) {
          return text;
        }
        if (fallback === null) {
          fallback = text;
        }
      }
      pos = tEnd;
    } else {
      const next = skipWireField(buf, afterTag, end, wireType);
      if (next === null) {
        return fallback;
      }
      pos = next;
    }
  }

  return fallback;
}

function decodeTripRouteId(buf: Uint8Array, start: number, end: number): string | null {
  let pos = start;
  while (pos < end) {
    const tagVarint = readVarint(buf, pos, end);
    if (!tagVarint) {
      return null;
    }
    const [tag, afterTag] = tagVarint;
    const fieldNumber = Math.floor(tag / 8);
    const wireType = tag & 7;

    if (fieldNumber === 5 && wireType === 2) {
      const lenVarint = readVarint(buf, afterTag, end);
      if (!lenVarint) {
        return null;
      }
      const [len, sStart] = lenVarint;
      if (sStart + len > end) {
        return null;
      }
      const routeId = UTF8_DECODER.decode(buf.subarray(sStart, sStart + len)).trim();
      return routeId || null;
    }

    const next = skipWireField(buf, afterTag, end, wireType);
    if (next === null) {
      return null;
    }
    pos = next;
  }
  return null;
}

function decodeEntitySelectorRoute(buf: Uint8Array, start: number, end: number): string | null {
  let pos = start;
  while (pos < end) {
    const tagVarint = readVarint(buf, pos, end);
    if (!tagVarint) {
      return null;
    }
    const [tag, afterTag] = tagVarint;
    const fieldNumber = Math.floor(tag / 8);
    const wireType = tag & 7;

    if (fieldNumber === 2 && wireType === 2) {
      const lenVarint = readVarint(buf, afterTag, end);
      if (!lenVarint) {
        return null;
      }
      const [len, sStart] = lenVarint;
      if (sStart + len > end) {
        return null;
      }
      const routeId = UTF8_DECODER.decode(buf.subarray(sStart, sStart + len)).trim();
      if (routeId) {
        return routeId;
      }
      pos = sStart + len;
    } else if (fieldNumber === 4 && wireType === 2) {
      const lenVarint = readVarint(buf, afterTag, end);
      if (!lenVarint) {
        return null;
      }
      const [len, tStart] = lenVarint;
      if (tStart + len > end) {
        return null;
      }
      const routeId = decodeTripRouteId(buf, tStart, tStart + len);
      if (routeId) {
        return routeId;
      }
      pos = tStart + len;
    } else {
      const next = skipWireField(buf, afterTag, end, wireType);
      if (next === null) {
        return null;
      }
      pos = next;
    }
  }
  return null;
}

function mapEffectEnumToSeverity(effectCode: number, headline: string): TransitAlertSeverity {
  const lower = headline.toLowerCase();
  if (
    effectCode === 1 ||
    lower.includes("no service") ||
    lower.includes("suspended") ||
    lower.includes("cancelled")
  ) {
    return "severe";
  }
  if (
    effectCode === 2 ||
    effectCode === 3 ||
    lower.includes("delay") ||
    lower.includes("reduced service")
  ) {
    return "major";
  }
  if (
    effectCode === 4 ||
    effectCode === 6 ||
    effectCode === 9 ||
    lower.includes("detour") ||
    lower.includes("stop moved") ||
    lower.includes("stop closed")
  ) {
    return "minor";
  }
  return "info";
}

function isVivaRouteOrHeadline(affectedRoutes: readonly string[], headline: string): boolean {
  if (/\bviva\b/i.test(headline)) {
    return true;
  }
  return affectedRoutes.some((route) => {
    const upper = route.trim().toUpperCase();
    return (
      upper.includes("VIVA") ||
      VIVA_NUMERIC_PREFIXES.some((prefix) => upper === prefix || upper.startsWith(prefix))
    );
  });
}

function decodeAlertMessage(
  buf: Uint8Array,
  start: number,
  end: number,
  entityId: string,
  observedAt: string,
): TransitAlertSummary | null {
  const affectedRoutes: string[] = [];
  let effectCode = 0;
  let headerText: string | null = null;
  let descriptionText: string | null = null;
  let pos = start;

  while (pos < end) {
    const tagVarint = readVarint(buf, pos, end);
    if (!tagVarint) {
      break;
    }
    const [tag, afterTag] = tagVarint;
    const fieldNumber = Math.floor(tag / 8);
    const wireType = tag & 7;

    if (fieldNumber === 5 && wireType === 2) {
      const lenVarint = readVarint(buf, afterTag, end);
      if (!lenVarint) {
        break;
      }
      const [len, sStart] = lenVarint;
      if (sStart + len > end) {
        break;
      }
      const routeId = decodeEntitySelectorRoute(buf, sStart, sStart + len);
      if (routeId && !affectedRoutes.includes(routeId)) {
        affectedRoutes.push(routeId);
      }
      pos = sStart + len;
    } else if (fieldNumber === 7 && wireType === 0) {
      const valVarint = readVarint(buf, afterTag, end);
      if (!valVarint) {
        break;
      }
      effectCode = valVarint[0];
      pos = valVarint[1];
    } else if (fieldNumber === 10 && wireType === 2) {
      const lenVarint = readVarint(buf, afterTag, end);
      if (!lenVarint) {
        break;
      }
      const [len, sStart] = lenVarint;
      if (sStart + len > end) {
        break;
      }
      headerText = decodeTranslatedString(buf, sStart, sStart + len);
      pos = sStart + len;
    } else if (fieldNumber === 11 && wireType === 2) {
      const lenVarint = readVarint(buf, afterTag, end);
      if (!lenVarint) {
        break;
      }
      const [len, sStart] = lenVarint;
      if (sStart + len > end) {
        break;
      }
      descriptionText = decodeTranslatedString(buf, sStart, sStart + len);
      pos = sStart + len;
    } else {
      const next = skipWireField(buf, afterTag, end, wireType);
      if (next === null) {
        break;
      }
      pos = next;
    }
  }

  const headline = headerText || descriptionText;
  if (!headline) {
    return null;
  }

  return {
    id: entityId,
    agency: isVivaRouteOrHeadline(affectedRoutes, headline) ? "VIVA" : "YRT",
    severity: mapEffectEnumToSeverity(effectCode, headline),
    headline,
    affectedRoutes,
    observedAt,
  };
}

/**
 * Clean zero-dependency GTFS-RT v2.0 binary protobuf wire decoder for FeedMessage -> Alert entities.
 */
export function parseYrtAlertsBinary(
  bytes: Uint8Array,
  now: Date = new Date(),
): ParsedBinaryAlerts {
  if (bytes.byteLength === 0 || looksLikeHtmlBytes(bytes)) {
    return { hasHeader: false, headerTimestampSec: null, alerts: [] };
  }

  let hasHeader = false;
  let headerTimestampSec: number | null = null;
  const rawEntities: Array<{ start: number; end: number }> = [];
  let pos = 0;
  const end = bytes.byteLength;

  while (pos < end) {
    const tagVarint = readVarint(bytes, pos, end);
    if (!tagVarint) {
      return { hasHeader: false, headerTimestampSec: null, alerts: [] };
    }
    const [tag, afterTag] = tagVarint;
    const fieldNumber = Math.floor(tag / 8);
    const wireType = tag & 7;

    if (fieldNumber === 1 && wireType === 2) {
      const lenVarint = readVarint(bytes, afterTag, end);
      if (!lenVarint) {
        return { hasHeader: false, headerTimestampSec: null, alerts: [] };
      }
      const [len, hStart] = lenVarint;
      const hEnd = hStart + len;
      if (hEnd > end) {
        return { hasHeader: false, headerTimestampSec: null, alerts: [] };
      }

      let hasVersion = false;
      let hPos = hStart;
      while (hPos < hEnd) {
        const hTag = readVarint(bytes, hPos, hEnd);
        if (!hTag) {
          return { hasHeader: false, headerTimestampSec: null, alerts: [] };
        }
        const [ht, hAfter] = hTag;
        const hf = Math.floor(ht / 8);
        const hw = ht & 7;
        if (hf === 1 && hw === 2) {
          const vLen = readVarint(bytes, hAfter, hEnd);
          if (!vLen || vLen[1] + vLen[0] > hEnd) {
            return { hasHeader: false, headerTimestampSec: null, alerts: [] };
          }
          const ver = UTF8_DECODER.decode(bytes.subarray(vLen[1], vLen[1] + vLen[0])).trim();
          if (ver.length > 0) {
            hasVersion = true;
          }
          hPos = vLen[1] + vLen[0];
        } else if (hf === 3 && hw === 0) {
          const tsVal = readVarint(bytes, hAfter, hEnd);
          if (!tsVal) {
            return { hasHeader: false, headerTimestampSec: null, alerts: [] };
          }
          if (tsVal[0] > 0) {
            headerTimestampSec = tsVal[0];
          }
          hPos = tsVal[1];
        } else {
          const next = skipWireField(bytes, hAfter, hEnd, hw);
          if (next === null) {
            return { hasHeader: false, headerTimestampSec: null, alerts: [] };
          }
          hPos = next;
        }
      }
      if (hasVersion || headerTimestampSec !== null) {
        hasHeader = true;
      }
      pos = hEnd;
    } else if (fieldNumber === 2 && wireType === 2) {
      const lenVarint = readVarint(bytes, afterTag, end);
      if (!lenVarint) {
        return { hasHeader: false, headerTimestampSec: null, alerts: [] };
      }
      const [len, eStart] = lenVarint;
      const eEnd = eStart + len;
      if (eEnd > end) {
        return { hasHeader: false, headerTimestampSec: null, alerts: [] };
      }
      rawEntities.push({ start: eStart, end: eEnd });
      pos = eEnd;
    } else {
      const next = skipWireField(bytes, afterTag, end, wireType);
      if (next === null) {
        return { hasHeader: false, headerTimestampSec: null, alerts: [] };
      }
      pos = next;
    }
  }

  if (!hasHeader) {
    return { hasHeader: false, headerTimestampSec: null, alerts: [] };
  }

  const observedAt =
    headerTimestampSec !== null
      ? feedTimestampIso(headerTimestampSec, Math.floor(now.getTime() / 1000))
      : now.toISOString();

  const alerts: TransitAlertSummary[] = [];
  for (const entityRange of rawEntities) {
    let entityId = "";
    let alertRange: { start: number; end: number } | null = null;
    let ePos = entityRange.start;

    while (ePos < entityRange.end) {
      const eTag = readVarint(bytes, ePos, entityRange.end);
      if (!eTag) {
        break;
      }
      const [et, eAfter] = eTag;
      const ef = Math.floor(et / 8);
      const ew = et & 7;

      if (ef === 1 && ew === 2) {
        const idLen = readVarint(bytes, eAfter, entityRange.end);
        if (!idLen || idLen[1] + idLen[0] > entityRange.end) {
          break;
        }
        entityId = UTF8_DECODER.decode(bytes.subarray(idLen[1], idLen[1] + idLen[0])).trim();
        ePos = idLen[1] + idLen[0];
      } else if (ef === 5 && ew === 2) {
        const aLen = readVarint(bytes, eAfter, entityRange.end);
        if (!aLen || aLen[1] + aLen[0] > entityRange.end) {
          break;
        }
        alertRange = { start: aLen[1], end: aLen[1] + aLen[0] };
        ePos = aLen[1] + aLen[0];
      } else {
        const next = skipWireField(bytes, eAfter, entityRange.end, ew);
        if (next === null) {
          break;
        }
        ePos = next;
      }
    }

    if (entityId && alertRange) {
      const decoded = decodeAlertMessage(
        bytes,
        alertRange.start,
        alertRange.end,
        entityId,
        observedAt,
      );
      if (decoded) {
        alerts.push(decoded);
      }
    }
  }

  return { hasHeader: true, headerTimestampSec, alerts };
}

/**
 * Pure Anti-Flap Last-Known-Good (LKG) selector for YRT/VIVA alerts.
 * Retains non-empty alerts across 0-entity empty flaps for up to 90 seconds.
 */
export function selectYrtAlertSnapshot(
  incoming: ParsedBinaryAlerts,
  previous: CachedYrtAlertsSnapshot | null,
  nowSec: number,
  maxLkgAgeSec: number = YRT_ALERTS_LKG_MAX_AGE_SEC,
): {
  snapshot: CachedYrtAlertsSnapshot | null;
  alerts: TransitAlertSummary[];
  freshness: FeedFreshness;
  usedLkgFallback: boolean;
} {
  const incomingTs = plausibleFeedTimestampSec(incoming.headerTimestampSec, nowSec) ?? nowSec;

  if (incoming.alerts.length > 0) {
    const ageSec = Math.max(0, nowSec - incomingTs);
    const snapshot: CachedYrtAlertsSnapshot = {
      alerts: incoming.alerts,
      headerTimestampSec: incomingTs,
      observedAt: feedTimestampIso(incomingTs, nowSec),
      fetchedAtSec: nowSec,
    };
    return {
      snapshot,
      alerts: snapshot.alerts,
      freshness: {
        status: ageSec <= YRT_ALERTS_FRESH_TTL_SEC ? "live" : "stale",
        source: "yrt_gtfsrt",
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
        source: "yrt_gtfsrt",
        observedAt: previous.observedAt,
        ageSec,
        degradedReason: "FEED_FLAP_LKG",
      },
      usedLkgFallback: true,
    };
  }

  const observedAt = feedTimestampIso(incomingTs, nowSec);
  const ageSec = Math.max(0, nowSec - incomingTs);
  const emptySnapshot: CachedYrtAlertsSnapshot = {
    alerts: [],
    headerTimestampSec: incomingTs,
    observedAt,
    fetchedAtSec: nowSec,
  };
  return {
    snapshot: emptySnapshot,
    alerts: [],
    freshness: {
      status: ageSec <= YRT_ALERTS_FRESH_TTL_SEC ? "live" : "stale",
      source: "yrt_gtfsrt",
      observedAt,
      ageSec,
    },
    usedLkgFallback: false,
  };
}

function lkgFallbackResult(
  previous: CachedYrtAlertsSnapshot,
  nowSec: number,
  reason: "FEED_FLAP_LKG" | "FEED_TIMEOUT",
): ProviderResult<TransitAlertSummary[]> {
  return {
    ok: true,
    data: previous.alerts,
    freshness: {
      status: "stale",
      source: "yrt_gtfsrt",
      observedAt: previous.observedAt,
      ageSec: Math.max(0, nowSec - previous.headerTimestampSec),
      degradedReason: reason,
    },
  };
}

async function performYrtAlertsFetch(
  url: string,
  fetchImpl: typeof fetch,
  now: Date,
  nowSec: number,
): Promise<ProviderResult<TransitAlertSummary[]>> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/x-google-protobuf, application/octet-stream" },
      redirect: "manual",
      signal: AbortSignal.timeout(YRT_ALERTS_TIMEOUT_MS),
    });
  } catch (error) {
    const isTimeout =
      error instanceof DOMException
        ? error.name === "TimeoutError" || error.name === "AbortError"
        : error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");

    if (
      cachedYrtSnapshot &&
      nowSec - cachedYrtSnapshot.fetchedAtSec <= YRT_ALERTS_LKG_MAX_AGE_SEC
    ) {
      return lkgFallbackResult(
        cachedYrtSnapshot,
        nowSec,
        isTimeout ? "FEED_TIMEOUT" : "FEED_FLAP_LKG",
      );
    }

    return {
      ok: false,
      code: isTimeout ? "TIMEOUT" : "UPSTREAM_ERROR",
      retryable: true,
      provider: "yrt_gtfsrt",
      message: isTimeout
        ? "YRT/VIVA alerts feed timed out."
        : "Unable to reach YRT/VIVA alerts feed.",
    };
  }

  if (!response.ok) {
    if (
      cachedYrtSnapshot &&
      nowSec - cachedYrtSnapshot.fetchedAtSec <= YRT_ALERTS_LKG_MAX_AGE_SEC
    ) {
      return lkgFallbackResult(cachedYrtSnapshot, nowSec, "FEED_FLAP_LKG");
    }
    return {
      ok: false,
      code: response.status === 429 ? "RATE_LIMITED" : "UPSTREAM_ERROR",
      retryable: response.status >= 500 || response.status === 429,
      provider: "yrt_gtfsrt",
      message: `YRT/VIVA alerts feed returned HTTP ${response.status}.`,
    };
  }

  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  let bytes: Uint8Array;
  try {
    bytes = (await readBodyCapped(response)) ?? new Uint8Array(0);
    if (bytes.byteLength === 0) throw new Error("oversized");
  } catch {
    return {
      ok: false,
      code: "INVALID_RESPONSE",
      retryable: true,
      provider: "yrt_gtfsrt",
      message: "Failed to read YRT/VIVA alerts payload.",
    };
  }

  if (contentType.includes("text/html") || looksLikeHtmlBytes(bytes)) {
    if (
      cachedYrtSnapshot &&
      nowSec - cachedYrtSnapshot.fetchedAtSec <= YRT_ALERTS_LKG_MAX_AGE_SEC
    ) {
      return lkgFallbackResult(cachedYrtSnapshot, nowSec, "FEED_FLAP_LKG");
    }
    return {
      ok: false,
      code: "INVALID_RESPONSE",
      retryable: false,
      provider: "yrt_gtfsrt",
      message: "YRT/VIVA alerts endpoint returned an HTML page instead of GTFS-RT protobuf.",
    };
  }

  const parsed = parseYrtAlertsBinary(bytes, now);
  if (!parsed.hasHeader) {
    if (
      cachedYrtSnapshot &&
      nowSec - cachedYrtSnapshot.fetchedAtSec <= YRT_ALERTS_LKG_MAX_AGE_SEC
    ) {
      return lkgFallbackResult(cachedYrtSnapshot, nowSec, "FEED_FLAP_LKG");
    }
    return {
      ok: false,
      code: "INVALID_RESPONSE",
      retryable: false,
      provider: "yrt_gtfsrt",
      message: "YRT/VIVA alerts payload was missing a valid GTFS-RT header.",
    };
  }

  const selected = selectYrtAlertSnapshot(parsed, cachedYrtSnapshot, nowSec);
  if (selected.snapshot) {
    cachedYrtSnapshot = selected.snapshot;
  }

  return {
    ok: true,
    data: selected.alerts,
    freshness: selected.freshness,
  };
}

/**
 * Fetches live keyless YRT/VIVA GTFS-RT ServiceAlerts with single-flight coalescing & 90s LKG guard.
 */
export async function fetchYrtAlerts(
  options: FetchYrtAlertsOptions = {},
): Promise<ProviderResult<TransitAlertSummary[]>> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? new Date();
  const nowSec = Math.floor(now.getTime() / 1000);
  const url = options.url ?? YRT_ALERTS_PROTO_URL;

  if (
    !options.bypassFreshCache &&
    cachedYrtSnapshot &&
    nowSec - cachedYrtSnapshot.fetchedAtSec < YRT_ALERTS_FRESH_TTL_SEC
  ) {
    const ageSec = Math.max(0, nowSec - cachedYrtSnapshot.headerTimestampSec);
    return {
      ok: true,
      data: cachedYrtSnapshot.alerts,
      freshness: {
        status: ageSec <= YRT_ALERTS_FRESH_TTL_SEC ? "live" : "stale",
        source: "yrt_gtfsrt",
        observedAt: cachedYrtSnapshot.observedAt,
        ageSec,
      },
    };
  }

  const existing = inFlightYrtAlerts.get(url);
  if (existing && !options.bypassFreshCache) {
    return existing;
  }

  const pending = performYrtAlertsFetch(url, fetchImpl, now, nowSec).finally(() => {
    if (inFlightYrtAlerts.get(url) === pending) inFlightYrtAlerts.delete(url);
  });
  inFlightYrtAlerts.set(url, pending);
  return pending;
}

function normalizeYrtRouteTokens(raw: string): string[] {
  const upper = raw.trim().toUpperCase();
  if (!upper) {
    return [];
  }
  const tokens = new Set<string>();
  const mappedColor = VIVA_COLOR_TO_ROUTE[upper];
  if (mappedColor) {
    tokens.add(mappedColor);
  }
  for (const [colorKey, routeNum] of Object.entries(VIVA_COLOR_TO_ROUTE)) {
    if (colorKey.startsWith("VIVA ") && upper.includes(colorKey)) {
      tokens.add(routeNum);
    }
  }
  const fiveDigitViva = /^(60[1-7])\d{2}$/.exec(upper);
  if (fiveDigitViva?.[1]) {
    tokens.add(fiveDigitViva[1]);
  }
  const leadingNum = /^(\d+)/.exec(upper);
  if (leadingNum?.[1]) {
    tokens.add(leadingNum[1]);
  } else {
    tokens.add(upper);
  }
  return [...tokens];
}

export function hasYrtOrVivaTransitLeg(estimate: ModeEstimate): boolean {
  return (
    estimate.mode === "transit" &&
    estimate.legs.some((leg) => leg.agency === "YRT" || leg.agency === "VIVA")
  );
}

/**
 * Matches YRT/VIVA alerts whose affectedRoutes intersect any YRT or VIVA leg on a transit estimate.
 */
export function matchYrtAlertsForTransitEstimate(
  estimate: ModeEstimate,
  alerts: readonly TransitAlertSummary[],
): TransitAlertSummary[] {
  if (!hasYrtOrVivaTransitLeg(estimate) || alerts.length === 0) {
    return [];
  }

  const routeTokens = new Set<string>();
  for (const leg of estimate.legs) {
    if (leg.agency !== "YRT" && leg.agency !== "VIVA") {
      continue;
    }
    for (const candidate of [leg.lineShortName, leg.lineName, leg.label]) {
      if (!candidate) {
        continue;
      }
      for (const token of normalizeYrtRouteTokens(candidate)) {
        routeTokens.add(token);
      }
    }
  }

  if (routeTokens.size === 0) {
    return [];
  }

  return alerts.filter((alert) =>
    alert.affectedRoutes.some((routeId) =>
      normalizeYrtRouteTokens(routeId).some((token) => routeTokens.has(token)),
    ),
  );
}
