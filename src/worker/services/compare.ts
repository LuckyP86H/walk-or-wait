import { estimateFallbackWalkMinutes, scoreAndRecommend } from "../../shared/decision.ts";
import type {
  ApiError,
  AttributionNotice,
  CompareRequest,
  CompareResponse,
  ModeEstimate,
  ProviderResult,
  TransitAlertSummary,
  TravelMode,
} from "../../shared/types.ts";
import { isDemoMode, type WorkerEnv } from "../env.ts";
import { buildDemoCompareBundle } from "../providers/demo-fixtures.ts";
import {
  buildGoogleMapsDeepLink,
  fetchGoogleRouteEstimate,
  GOOGLE_MAPS_ATTRIBUTION,
} from "../providers/google-maps.ts";
import { assessDisruption } from "../providers/jev.ts";
import {
  fetchTtcAlerts,
  matchAlertsForTransitEstimate,
  TTC_OPEN_DATA_ATTRIBUTION,
} from "../providers/ttc-alerts.ts";

export interface CompareDependencies {
  fetchImpl?: typeof fetch;
  now?: Date;
}

export type CompareExecutionResult =
  { ok: true; response: CompareResponse } | { ok: false; status: 503; error: ApiError };

function buildUnavailableEstimate(params: {
  mode: TravelMode;
  nowIso: string;
  degradedReason: "FEED_TIMEOUT" | "QUOTA_SHED_TRAFFIC" | "UPSTREAM_5XX" | "NO_SERVICE";
  unavailableReason: string;
}): ModeEstimate {
  return {
    mode: params.mode,
    status: "unavailable",
    doorToDoorMinutes: null,
    distanceMeters: null,
    freshness: {
      status: "unavailable",
      source: "google_routes",
      observedAt: params.nowIso,
      ageSec: 0,
      degradedReason: params.degradedReason,
    },
    legs: [],
    unavailableReason: params.unavailableReason,
  };
}

function buildHaversineWalkEstimate(
  request: CompareRequest,
  nowIso: string,
  degradedReason: "FEED_TIMEOUT" | "UPSTREAM_5XX",
): ModeEstimate {
  const fallback = estimateFallbackWalkMinutes(request.origin.coords, request.destination.coords);
  return {
    mode: "walk",
    status: "available",
    doorToDoorMinutes: fallback.minutes,
    distanceMeters: fallback.distanceMeters,
    freshness: {
      status: "estimated",
      source: "haversine_fallback",
      observedAt: nowIso,
      ageSec: 0,
      degradedReason,
    },
    legs: [
      {
        kind: "walk",
        durationMinutes: fallback.minutes,
        label: `Approximate walk to ${request.destination.label}`,
      },
    ],
    externalMapUrl: buildGoogleMapsDeepLink(
      request.origin.coords,
      request.destination.coords,
      "walk",
    ),
  };
}

function unwrapSettled<T>(
  settled: PromiseSettledResult<ProviderResult<T>>,
  provider: "google_routes" | "ttc_alerts",
): ProviderResult<T> {
  if (settled.status === "fulfilled") {
    return settled.value;
  }
  return {
    ok: false,
    code: "UPSTREAM_ERROR",
    retryable: true,
    provider,
    message: "Unexpected upstream failure.",
  };
}

export async function executeCompare(
  request: CompareRequest,
  env: WorkerEnv,
  requestId: string,
  deps: CompareDependencies = {},
): Promise<CompareExecutionResult> {
  const now = deps.now ?? new Date();
  const nowIso = now.toISOString();
  const includeDrive = request.preferences?.includeDrive !== false;
  const parkingBufferMinutes = request.preferences?.parkingBufferMinutes;
  const departureTime = request.departureTime ?? nowIso;

  if (isDemoMode(env)) {
    const bundle = buildDemoCompareBundle({
      origin: request.origin,
      destination: request.destination,
      includeDrive,
      ...(parkingBufferMinutes !== undefined ? { parkingBufferMinutes } : {}),
      now,
    });

    const recommendation = scoreAndRecommend(bundle.estimates, request.preferences);

    return {
      ok: true,
      response: {
        requestId,
        generatedAt: nowIso,
        departureTime,
        demoMode: true,
        origin: request.origin,
        destination: request.destination,
        estimates: bundle.estimates,
        recommendation,
        alerts: bundle.alerts,
        degradedNotices: bundle.degradedNotices,
        attributions: [],
      },
    };
  }

  const apiKey = env.GOOGLE_MAPS_API_KEY?.trim() ?? "";
  const fetchImpl = deps.fetchImpl ?? fetch;

  const walkPromise = fetchGoogleRouteEstimate({
    mode: "walk",
    origin: request.origin,
    destination: request.destination,
    apiKey,
    fetchImpl,
    now,
  });

  const transitPromise = fetchGoogleRouteEstimate({
    mode: "transit",
    origin: request.origin,
    destination: request.destination,
    ...(request.departureTime ? { departureTime: request.departureTime } : {}),
    apiKey,
    fetchImpl,
    now,
  });

  const drivePromise: Promise<ProviderResult<ModeEstimate>> | null = includeDrive
    ? fetchGoogleRouteEstimate({
        mode: "drive",
        origin: request.origin,
        destination: request.destination,
        ...(request.departureTime ? { departureTime: request.departureTime } : {}),
        ...(parkingBufferMinutes !== undefined ? { parkingBufferMinutes } : {}),
        trafficAware: true,
        apiKey,
        fetchImpl,
        now,
      })
    : null;

  const alertsPromise = fetchTtcAlerts({ fetchImpl, now });

  const [walkSettled, transitSettled, driveSettled, alertsSettled] = await Promise.allSettled([
    walkPromise,
    transitPromise,
    drivePromise ?? Promise.resolve(null),
    alertsPromise,
  ]);

  const walkResult = unwrapSettled(walkSettled, "google_routes");
  const transitResult = unwrapSettled(transitSettled, "google_routes");
  const alertsResult = unwrapSettled(alertsSettled, "ttc_alerts");

  let driveResult: ProviderResult<ModeEstimate> | null = null;
  if (includeDrive && driveSettled.status === "fulfilled" && driveSettled.value !== null) {
    driveResult = driveSettled.value;
  } else if (includeDrive && driveSettled.status === "rejected") {
    driveResult = {
      ok: false,
      code: "UPSTREAM_ERROR",
      retryable: true,
      provider: "google_routes",
      message: "Unexpected driving upstream failure.",
    };
  }

  // If live traffic Drive was rate-limited, try once with TRAFFIC_UNAWARE (Essentials SKU)
  if (driveResult && !driveResult.ok && driveResult.code === "RATE_LIMITED") {
    const shedDrive = await fetchGoogleRouteEstimate({
      mode: "drive",
      origin: request.origin,
      destination: request.destination,
      ...(parkingBufferMinutes !== undefined ? { parkingBufferMinutes } : {}),
      trafficAware: false,
      apiKey,
      fetchImpl,
      now,
    });
    if (shedDrive.ok) {
      driveResult = shedDrive;
    }
  }

  const anyRouteSucceeded = walkResult.ok || transitResult.ok || Boolean(driveResult?.ok);

  if (!anyRouteSucceeded) {
    const failures = [walkResult, transitResult, driveResult]
      .map((result) => (result && !result.ok ? result.code : null))
      .filter(Boolean);
    return {
      ok: false,
      status: 503,
      error: {
        code: "UPSTREAMS_UNAVAILABLE",
        message: `No live routes returned (${[...new Set(failures)].join(", ")}). No sample times have been substituted.`,
        retryable: true,
        requestId,
        retryAfterSec: 15,
      },
    };
  }

  const degradedNotices: string[] = [];
  const attributions: AttributionNotice[] = [GOOGLE_MAPS_ATTRIBUTION];
  let matchedAlerts: TransitAlertSummary[] = [];

  // Walk estimate (falls back to Haversine when another live mode succeeded)
  let walkEstimate: ModeEstimate;
  if (walkResult.ok) {
    walkEstimate = walkResult.data;
  } else {
    walkEstimate = buildHaversineWalkEstimate(
      request,
      nowIso,
      walkResult.code === "TIMEOUT" ? "FEED_TIMEOUT" : "UPSTREAM_5XX",
    );
    degradedNotices.push(
      "Live walking directions were unavailable — showing an approximate walking time.",
    );
  }

  // Transit estimate
  let transitEstimate: ModeEstimate;
  if (transitResult.ok) {
    transitEstimate = transitResult.data;
  } else if (transitResult.code === "NO_SERVICE") {
    transitEstimate = buildUnavailableEstimate({
      mode: "transit",
      nowIso,
      degradedReason: "NO_SERVICE",
      unavailableReason: "No transit service found for this trip right now.",
    });
  } else {
    transitEstimate = buildUnavailableEstimate({
      mode: "transit",
      nowIso,
      degradedReason: transitResult.code === "TIMEOUT" ? "FEED_TIMEOUT" : "UPSTREAM_5XX",
      unavailableReason: "Live transit routing is temporarily unavailable.",
    });
    degradedNotices.push("Live transit routing did not respond — comparing remaining options.");
  }

  // TTC service alerts enrichment
  if (alertsResult.ok) {
    attributions.push(TTC_OPEN_DATA_ATTRIBUTION);
    if (alertsResult.freshness.degradedReason === "FEED_FLAP_LKG") {
      degradedNotices.push(
        "TTC alert feed briefly interrupted — using recently cached service alerts.",
      );
    }
    if (transitEstimate.status === "available") {
      matchedAlerts = matchAlertsForTransitEstimate(transitEstimate, alertsResult.data);
      if (matchedAlerts.length > 0) {
        transitEstimate = {
          ...transitEstimate,
          activeAlerts: matchedAlerts,
        };
      }
    }
  } else {
    degradedNotices.push("Live TTC service alerts are temporarily unavailable.");
  }

  // Drive estimate (if requested)
  const estimates: ModeEstimate[] = [walkEstimate, transitEstimate];
  if (includeDrive && driveResult) {
    if (driveResult.ok) {
      estimates.push(driveResult.data);
      if (driveResult.data.freshness.degradedReason === "QUOTA_SHED_TRAFFIC") {
        degradedNotices.push(
          "Live driving traffic was rate-limited — showing standard driving time without live traffic.",
        );
      }
    } else if (driveResult.code === "RATE_LIMITED") {
      estimates.push(
        buildUnavailableEstimate({
          mode: "drive",
          nowIso,
          degradedReason: "QUOTA_SHED_TRAFFIC",
          unavailableReason: "Driving ETA is temporarily rate-limited.",
        }),
      );
      degradedNotices.push("Driving times were rate-limited — comparing walking and transit.");
    } else {
      estimates.push(
        buildUnavailableEstimate({
          mode: "drive",
          nowIso,
          degradedReason: driveResult.code === "TIMEOUT" ? "FEED_TIMEOUT" : "UPSTREAM_5XX",
          unavailableReason: "Driving ETA is temporarily unavailable.",
        }),
      );
      degradedNotices.push("Driving times did not respond — comparing remaining options.");
    }
  }

  const degradedTtc =
    transitEstimate.legs.some((leg) => leg.agency === "TTC") &&
    (!alertsResult.ok || alertsResult.freshness.status !== "live");
  const jevStartedAt = Date.now();
  const judgment = degradedTtc
    ? { status: "feed_degraded" as const }
    : await assessDisruption(matchedAlerts, env.TYPESAFE_API_KEY, fetchImpl, (failure) => {
        console.warn(
          JSON.stringify({
            event: "jev.assessment_failed",
            requestId,
            durationMs: Date.now() - jevStartedAt,
            ...failure,
          }),
        );
      });
  const recommendation = scoreAndRecommend(estimates, request.preferences, judgment);

  return {
    ok: true,
    response: {
      requestId,
      generatedAt: nowIso,
      departureTime,
      demoMode: false,
      origin: request.origin,
      destination: request.destination,
      estimates,
      recommendation,
      alerts: matchedAlerts,
      degradedNotices,
      attributions,
    },
  };
}
