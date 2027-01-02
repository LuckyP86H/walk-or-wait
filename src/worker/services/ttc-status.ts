import type {
  ApiError,
  AttributionNotice,
  FeedFreshness,
  LiveTtcStatus,
  ProviderResult,
  TransitAlertSummary,
} from "../../shared/types.ts";
import { fetchTtcAlerts, TTC_OPEN_DATA_ATTRIBUTION } from "../providers/ttc-alerts.ts";
import {
  fetchTtcSubway,
  TTC_SUBWAY_OMITTED_LINES,
  type TtcSubwaySnapshot,
} from "../providers/ttc-subway.ts";
import { fetchYrtAlerts, YRT_VIVA_ATTRIBUTION } from "../providers/yrt-alerts.ts";

export interface TtcStatusDependencies {
  fetchImpl?: typeof fetch;
  now?: Date;
  bypassFreshCache?: boolean;
}

export interface SubwayStatusSummary {
  activeLines: string[];
  tripCount: number;
  stopUpdateCount: number;
  lineTripCounts: Record<string, number>;
  omittedLines: string[];
  freshness: FeedFreshness;
}

export interface TtcStatusResponse {
  ok: true;
  service: "walk-or-wait";
  generatedAt: string;
  liveTtcStatus: LiveTtcStatus;
  alerts: TransitAlertSummary[];
  subway: SubwayStatusSummary;
  alertsFreshness: FeedFreshness;
  limitations: string[];
  attributions: AttributionNotice[];
}

export type TtcStatusExecutionResult =
  { ok: true; response: TtcStatusResponse } | { ok: false; status: 503; error: ApiError };

export interface TransitStatusResponse {
  ok: true;
  service: "walk-or-wait";
  generatedAt: string;
  liveTtcStatus?: LiveTtcStatus;
  agencies: {
    ttc: {
      alertsCount: number;
      alertsFreshness: FeedFreshness;
      subway: SubwayStatusSummary;
    };
    yrtViva: {
      alertsCount: number;
      alerts: TransitAlertSummary[];
      freshness: FeedFreshness;
    };
  };
  alerts: TransitAlertSummary[];
  limitations: string[];
  attributions: AttributionNotice[];
}

export type TransitStatusExecutionResult =
  { ok: true; response: TransitStatusResponse } | { ok: false; status: 503; error: ApiError };

const SURFACE_DEFERRED_LIMITATION =
  "TTC surface bus and streetcar GTFS-RT feeds (~82–459 KB) are deferred to Phase 2 background polling to stay within edge CPU budgets.";

const GO_PHASE2_LIMITATION =
  "Direct Metrolinx GO Transit Open Data feed integration is planned for Phase 2 (GO routing uses Google Routes in Live Mode).";

function unavailableFreshness(
  source: "ttc_alerts" | "ttc_gtfsrt" | "yrt_gtfsrt",
  nowIso: string,
  code: string,
): FeedFreshness {
  return {
    status: "unavailable",
    source,
    observedAt: nowIso,
    ageSec: 0,
    degradedReason: code === "TIMEOUT" ? "FEED_TIMEOUT" : "UPSTREAM_5XX",
  };
}

/**
 * Combines live TTC alerts and subway trip-update results into a concise LiveTtcStatus summary.
 */
export function buildLiveTtcStatus(
  alertsResult: ProviderResult<TransitAlertSummary[]>,
  subwayResult: ProviderResult<TtcSubwaySnapshot>,
  nowIso: string,
): LiveTtcStatus | null {
  if (!alertsResult.ok && !subwayResult.ok) {
    return null;
  }

  const alertsCount = alertsResult.ok ? alertsResult.data.length : 0;
  const subwayLiveLines = subwayResult.ok ? subwayResult.data.activeLines : [];

  let freshness: FeedFreshness;
  if (alertsResult.ok && subwayResult.ok) {
    if (subwayResult.freshness.status !== "live") {
      freshness = subwayResult.freshness;
    } else if (alertsResult.freshness.status !== "live") {
      freshness = alertsResult.freshness;
    } else {
      freshness =
        subwayResult.freshness.ageSec >= alertsResult.freshness.ageSec
          ? subwayResult.freshness
          : alertsResult.freshness;
    }
  } else if (subwayResult.ok) {
    freshness = subwayResult.freshness;
  } else if (alertsResult.ok) {
    freshness = alertsResult.freshness;
  } else {
    freshness = unavailableFreshness("ttc_alerts", nowIso, "UPSTREAM_ERROR");
  }

  let note: string;
  if (alertsResult.ok && subwayResult.ok) {
    if (subwayLiveLines.length > 0) {
      note = `Live TTC alerts (${alertsCount}) and subway feed (Lines ${subwayLiveLines.join(", ")}); Line 5 Eglinton is not in the live feed.`;
    } else {
      note = `Live TTC alerts (${alertsCount}); live subway train feed returned no active trips.`;
    }
  } else if (alertsResult.ok) {
    note = `Live TTC alerts (${alertsCount}); live TTC subway feed is temporarily unavailable.`;
  } else {
    note = `Live TTC subway feed (Lines ${subwayLiveLines.join(", ") || "none"}); TTC service alerts are temporarily unavailable.`;
  }

  return {
    alertsCount,
    subwayLiveLines,
    freshness,
    note,
  };
}

function unwrapProviderSettled<T>(
  settled: PromiseSettledResult<ProviderResult<T>>,
  provider: "ttc_alerts" | "ttc_gtfsrt" | "yrt_gtfsrt",
): ProviderResult<T> {
  if (settled.status === "fulfilled") {
    return settled.value;
  }
  return {
    ok: false,
    code: "UPSTREAM_ERROR",
    retryable: true,
    provider,
    message: "Unexpected GTA transit feed failure.",
  };
}

function buildSubwaySummary(
  subwayResult: ProviderResult<TtcSubwaySnapshot>,
  nowIso: string,
): SubwayStatusSummary {
  if (subwayResult.ok) {
    return {
      activeLines: subwayResult.data.activeLines,
      tripCount: subwayResult.data.tripCount,
      stopUpdateCount: subwayResult.data.stopUpdateCount,
      lineTripCounts: subwayResult.data.lineTripCounts,
      omittedLines: subwayResult.data.omittedLines,
      freshness: subwayResult.freshness,
    };
  }
  return {
    activeLines: [],
    tripCount: 0,
    stopUpdateCount: 0,
    lineTripCounts: {},
    omittedLines: [...TTC_SUBWAY_OMITTED_LINES],
    freshness: unavailableFreshness("ttc_gtfsrt", nowIso, subwayResult.code),
  };
}

/**
 * Fetches live keyless TTC service alerts and subway trip coverage in parallel for GET /api/ttc/status.
 */
export async function executeTtcStatus(
  requestId: string,
  deps: TtcStatusDependencies = {},
): Promise<TtcStatusExecutionResult> {
  const now = deps.now ?? new Date();
  const nowIso = now.toISOString();
  const fetchOptions = {
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    now,
    ...(deps.bypassFreshCache ? { bypassFreshCache: true } : {}),
  };

  const [alertsSettled, subwaySettled] = await Promise.allSettled([
    fetchTtcAlerts(fetchOptions),
    fetchTtcSubway(fetchOptions),
  ]);

  const alertsResult = unwrapProviderSettled(alertsSettled, "ttc_alerts");
  const subwayResult = unwrapProviderSettled(subwaySettled, "ttc_gtfsrt");

  const liveTtcStatus = buildLiveTtcStatus(alertsResult, subwayResult, nowIso);
  if (!liveTtcStatus) {
    return {
      ok: false,
      status: 503,
      error: {
        code: "UPSTREAMS_UNAVAILABLE",
        message: "Live TTC open-data feeds are temporarily unavailable. Please try again shortly.",
        retryable: true,
        requestId,
        retryAfterSec: 15,
      },
    };
  }

  const limitations: string[] = [];
  if (subwayResult.ok) {
    limitations.push(subwayResult.data.limitationNote);
  } else {
    limitations.push(
      "Live TTC subway train tracking is temporarily unavailable; Line 5 Eglinton is also absent from this feed.",
    );
  }
  if (!alertsResult.ok) {
    limitations.push("Live TTC service alerts are temporarily unavailable.");
  } else if (alertsResult.freshness.degradedReason === "FEED_FLAP_LKG") {
    limitations.push("TTC alert feed briefly dropped — showing recently cached alerts.");
  }
  limitations.push(SURFACE_DEFERRED_LIMITATION);

  const alertsFreshness = alertsResult.ok
    ? alertsResult.freshness
    : unavailableFreshness("ttc_alerts", nowIso, alertsResult.code);

  return {
    ok: true,
    response: {
      ok: true,
      service: "walk-or-wait",
      generatedAt: nowIso,
      liveTtcStatus,
      alerts: alertsResult.ok ? alertsResult.data : [],
      subway: buildSubwaySummary(subwayResult, nowIso),
      alertsFreshness,
      limitations,
      attributions: [TTC_OPEN_DATA_ATTRIBUTION],
    },
  };
}

/**
 * Fetches GTA-wide keyless live feeds (TTC Alerts + TTC Subway + YRT/VIVA Alerts) in parallel for GET /api/transit/status.
 */
export async function executeTransitStatus(
  requestId: string,
  deps: TtcStatusDependencies = {},
): Promise<TransitStatusExecutionResult> {
  const now = deps.now ?? new Date();
  const nowIso = now.toISOString();
  const fetchOptions = {
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    now,
    ...(deps.bypassFreshCache ? { bypassFreshCache: true } : {}),
  };

  const [ttcAlertsSettled, ttcSubwaySettled, yrtAlertsSettled] = await Promise.allSettled([
    fetchTtcAlerts(fetchOptions),
    fetchTtcSubway(fetchOptions),
    fetchYrtAlerts(fetchOptions),
  ]);

  const ttcAlertsResult = unwrapProviderSettled(ttcAlertsSettled, "ttc_alerts");
  const ttcSubwayResult = unwrapProviderSettled(ttcSubwaySettled, "ttc_gtfsrt");
  const yrtAlertsResult = unwrapProviderSettled(yrtAlertsSettled, "yrt_gtfsrt");

  const anySucceeded = ttcAlertsResult.ok || ttcSubwayResult.ok || yrtAlertsResult.ok;
  if (!anySucceeded) {
    return {
      ok: false,
      status: 503,
      error: {
        code: "UPSTREAMS_UNAVAILABLE",
        message: "Live GTA transit open-data feeds are temporarily unavailable.",
        retryable: true,
        requestId,
        retryAfterSec: 15,
      },
    };
  }

  const liveTtcStatus = buildLiveTtcStatus(ttcAlertsResult, ttcSubwayResult, nowIso);
  const ttcAlerts = ttcAlertsResult.ok ? ttcAlertsResult.data : [];
  const yrtAlerts = yrtAlertsResult.ok ? yrtAlertsResult.data : [];

  const attributions: AttributionNotice[] = [];
  if (ttcAlertsResult.ok || ttcSubwayResult.ok) {
    attributions.push(TTC_OPEN_DATA_ATTRIBUTION);
  }
  if (yrtAlertsResult.ok) {
    attributions.push(YRT_VIVA_ATTRIBUTION);
  }

  const limitations: string[] = [];
  if (ttcSubwayResult.ok) {
    limitations.push(ttcSubwayResult.data.limitationNote);
  } else {
    limitations.push(
      "Live TTC subway train tracking is temporarily unavailable; Line 5 Eglinton is also absent from this feed.",
    );
  }
  if (!ttcAlertsResult.ok) {
    limitations.push("Live TTC service alerts are temporarily unavailable.");
  } else if (ttcAlertsResult.freshness.degradedReason === "FEED_FLAP_LKG") {
    limitations.push("TTC alert feed briefly dropped — showing recently cached alerts.");
  }
  if (!yrtAlertsResult.ok) {
    limitations.push("Live YRT/VIVA service alerts are temporarily unavailable.");
  } else if (yrtAlertsResult.freshness.degradedReason === "FEED_FLAP_LKG") {
    limitations.push("YRT/VIVA alert feed briefly dropped — showing recently cached alerts.");
  }
  limitations.push(SURFACE_DEFERRED_LIMITATION);
  limitations.push(GO_PHASE2_LIMITATION);

  const ttcAlertsFreshness = ttcAlertsResult.ok
    ? ttcAlertsResult.freshness
    : unavailableFreshness("ttc_alerts", nowIso, ttcAlertsResult.code);
  const yrtFreshness = yrtAlertsResult.ok
    ? yrtAlertsResult.freshness
    : unavailableFreshness("yrt_gtfsrt", nowIso, yrtAlertsResult.code);

  return {
    ok: true,
    response: {
      ok: true,
      service: "walk-or-wait",
      generatedAt: nowIso,
      ...(liveTtcStatus ? { liveTtcStatus } : {}),
      agencies: {
        ttc: {
          alertsCount: ttcAlerts.length,
          alertsFreshness: ttcAlertsFreshness,
          subway: buildSubwaySummary(ttcSubwayResult, nowIso),
        },
        yrtViva: {
          alertsCount: yrtAlerts.length,
          alerts: yrtAlerts,
          freshness: yrtFreshness,
        },
      },
      alerts: [...ttcAlerts, ...yrtAlerts],
      limitations,
      attributions,
    },
  };
}
