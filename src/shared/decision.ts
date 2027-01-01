import type {
  AlertJudgment,
  ComparePreferences,
  CompareRecommendation,
  DecisionConfidence,
  FreshnessStatus,
  LatLng,
  ModeEstimate,
  ModeScore,
  ScorePenalty,
  TransitAlertSummary,
  TravelMode,
} from "./types.ts";

export interface ScoringOptions extends ComparePreferences {
  /** Threshold in effective minutes where the top two options are surfaced as a close call. */
  closeCallMarginMinutes: number;
  /** Walk duration in minutes before a gentle fatigue adjustment begins. */
  maxComfortableWalkMinutes: number;
  /** Extra minutes added per 10 minutes walked above maxComfortableWalkMinutes (strictly monotonic). */
  walkFatiguePer10Min: number;
  /** Reliability buffer added when transit vehicles are bunched. */
  bunchingPenaltyMinutes: number;
  /** Extra friction minutes added per transit transfer. */
  transferPenaltyMinutes: number;
  /** Caution buffer when transit live data is stale (>60s old). */
  staleFeedPenaltyMinutes: number;
  /** Caution buffer when transit relies on timetable only (no live feed). */
  scheduledOnlyPenaltyMinutes: number;
  /** Caution buffer when an option uses a straight-line fallback estimate. */
  estimatedFallbackPenaltyMinutes: number;
  /** Buffer for a major service alert affecting the route. */
  majorAlertPenaltyMinutes: number;
  /** Buffer for a severe service disruption (e.g. shuttle buses replacing subway). */
  severeAlertPenaltyMinutes: number;
}

export const DEFAULT_SCORING_OPTIONS: ScoringOptions = {
  closeCallMarginMinutes: 3,
  maxComfortableWalkMinutes: 25,
  walkFatiguePer10Min: 2,
  bunchingPenaltyMinutes: 6,
  transferPenaltyMinutes: 3,
  staleFeedPenaltyMinutes: 4,
  scheduledOnlyPenaltyMinutes: 3,
  estimatedFallbackPenaltyMinutes: 3,
  majorAlertPenaltyMinutes: 8,
  severeAlertPenaltyMinutes: 18,
};

const MODE_TIE_ORDER: Record<TravelMode, number> = {
  walk: 0,
  transit: 1,
  drive: 2,
};

const FRESHNESS_TIE_ORDER: Record<FreshnessStatus, number> = {
  live: 0,
  scheduled: 1,
  stale: 2,
  estimated: 3,
  unavailable: 4,
};

const MODE_DISPLAY_NAME: Record<TravelMode, string> = {
  walk: "Walking",
  transit: "Transit",
  drive: "Driving",
};

const MODE_ACTION_VERB: Record<TravelMode, string> = {
  walk: "Walk",
  transit: "Take transit",
  drive: "Drive",
};

const EARTH_RADIUS_METERS = 6_371_000;
const URBAN_WALK_DETOUR_FACTOR = 1.35;
const AVERAGE_WALK_METERS_PER_MINUTE = 80; // 4.8 km/h

/**
 * Great-circle distance in meters between two WGS-84 coordinates.
 */
export function haversineDistanceMeters(a: LatLng, b: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return Math.round(2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h))));
}

/**
 * Conservative degraded-mode walking estimate when routing APIs are unavailable.
 */
export function estimateFallbackWalkMinutes(
  origin: LatLng,
  destination: LatLng,
): { distanceMeters: number; minutes: number } {
  const straightLineMeters = haversineDistanceMeters(origin, destination);
  const distanceMeters = Math.round(straightLineMeters * URBAN_WALK_DETOUR_FACTOR);
  const minutes = Math.max(1, Math.round(distanceMeters / AVERAGE_WALK_METERS_PER_MINUTE));
  return { distanceMeters, minutes };
}

function roundMinutes(value: number): number {
  return Math.round(value * 10) / 10;
}

function formatWholeMinutes(minutes: number): string {
  return `${Math.round(minutes)} min`;
}

function lowerFirst(text: string): string {
  const first = text.charAt(0);
  return first ? `${first.toLowerCase()}${text.slice(1)}` : text;
}

function highestAlertSeverity(
  alerts: TransitAlertSummary[] | undefined,
): "severe" | "major" | "minor" | "info" | null {
  if (!alerts || alerts.length === 0) {
    return null;
  }
  const rank: Record<TransitAlertSummary["severity"], number> = {
    info: 0,
    minor: 1,
    major: 2,
    severe: 3,
  };
  let worst: TransitAlertSummary["severity"] = "info";
  for (const alert of alerts) {
    if (rank[alert.severity] > rank[worst]) {
      worst = alert.severity;
    }
  }
  return worst;
}

function isUsableEstimate(estimate: ModeEstimate): estimate is ModeEstimate & {
  doorToDoorMinutes: number;
} {
  return (
    estimate.status === "available" &&
    typeof estimate.doorToDoorMinutes === "number" &&
    Number.isFinite(estimate.doorToDoorMinutes) &&
    estimate.doorToDoorMinutes >= 0
  );
}

function scoreSingleMode(estimate: ModeEstimate, options: ScoringOptions): ModeScore {
  if (!isUsableEstimate(estimate)) {
    const fallbackNote = estimate.unavailableReason ?? "Currently unavailable";
    return {
      mode: estimate.mode,
      available: false,
      rawMinutes: null,
      effectiveMinutes: null,
      penalties: [],
      highlights: [fallbackNote],
    };
  }

  const rawMinutes = roundMinutes(estimate.doorToDoorMinutes);
  const penalties: ScorePenalty[] = [];
  const highlights: string[] = [];

  if (estimate.mode === "walk") {
    highlights.push("No wait time");
    if (rawMinutes > options.maxComfortableWalkMinutes) {
      const overMinutes = rawMinutes - options.maxComfortableWalkMinutes;
      const fatigue = roundMinutes((overMinutes / 10) * options.walkFatiguePer10Min);
      if (fatigue > 0) {
        penalties.push({
          code: "WALK_FATIGUE",
          minutes: fatigue,
          reason: `It is a longer walk (over ${options.maxComfortableWalkMinutes} min)`,
        });
      }
    }
  }

  if (estimate.mode === "transit") {
    if (estimate.bunched) {
      penalties.push({
        code: "TRANSIT_BUNCHING",
        minutes: options.bunchingPenaltyMinutes,
        reason: "Vehicles are bunched, so wait times may slip",
      });
      highlights.push("Bunched vehicles");
    }

    const transfers = Math.max(0, Math.floor(estimate.transferCount ?? 0));
    if (transfers > 0) {
      penalties.push({
        code: "TRANSIT_TRANSFER",
        minutes: transfers * options.transferPenaltyMinutes,
        reason:
          transfers === 1
            ? "Transit requires 1 transfer"
            : `Transit requires ${transfers} transfers`,
      });
      highlights.push(transfers === 1 ? "1 transfer" : `${transfers} transfers`);
    } else if (estimate.transferCount === 0) {
      highlights.push("Direct route");
    }

    if (estimate.freshness.status === "stale") {
      penalties.push({
        code: "TRANSIT_STALE_FEED",
        minutes: options.staleFeedPenaltyMinutes,
        reason: "The live arrival feed is delayed",
      });
      highlights.push("Delayed live feed");
    } else if (estimate.freshness.status === "scheduled") {
      penalties.push({
        code: "TRANSIT_SCHEDULED_ONLY",
        minutes: options.scheduledOnlyPenaltyMinutes,
        reason: "It relies on scheduled times only (no live vehicle tracking)",
      });
      highlights.push("Scheduled estimate");
    }

    const worstAlert = highestAlertSeverity(estimate.activeAlerts);
    if (worstAlert === "severe") {
      penalties.push({
        code: "TRANSIT_ALERT_SEVERE",
        minutes: options.severeAlertPenaltyMinutes,
        reason: "A major disruption or shuttle buses are active on this line",
      });
      highlights.push("Major service disruption");
    } else if (worstAlert === "major") {
      penalties.push({
        code: "TRANSIT_ALERT_MAJOR",
        minutes: options.majorAlertPenaltyMinutes,
        reason: "An active service delay is reported on this route",
      });
      highlights.push("Service delay");
    }
  }

  if (estimate.mode === "drive") {
    const parkingBuffer = estimate.parkingBufferMinutes ?? 0;
    if (parkingBuffer > 0) {
      highlights.push(`Includes ${Math.round(parkingBuffer)} min parking`);
    }
    if ((estimate.trafficDelayMinutes ?? 0) >= 5) {
      highlights.push(`+${Math.round(estimate.trafficDelayMinutes ?? 0)} min traffic`);
    }
  }

  if (estimate.freshness.status === "estimated") {
    penalties.push({
      code: "ESTIMATED_FALLBACK",
      minutes: options.estimatedFallbackPenaltyMinutes,
      reason: "It uses an approximate estimate while live routing is unavailable",
    });
    highlights.push("Approx. estimate");
  }

  const cost =
    estimate.mode === "drive"
      ? options.driveCostCad
      : estimate.mode === "transit"
        ? options.transitCostCad
        : undefined;
  if (cost !== undefined) {
    highlights.push(`Your estimate: CAD $${cost.toFixed(2)}`);
    const costPenalty =
      cost > 0 && options.minutesPerDollar ? roundMinutes(cost * options.minutesPerDollar) : 0;
    if (costPenalty > 0)
      penalties.push({
        code: "TRIP_COST",
        minutes: costPenalty,
        reason: `${MODE_DISPLAY_NAME[estimate.mode]} costs CAD $${cost.toFixed(2)} at your entered price`,
      });
  }
  const walking =
    estimate.mode === "walk"
      ? rawMinutes
      : estimate.legs.reduce((n, leg) => n + (leg.kind === "walk" ? leg.durationMinutes : 0), 0);
  const weatherPenalty =
    walking > 0 && options.weatherWalkingWeight
      ? roundMinutes(walking * options.weatherWalkingWeight)
      : 0;
  if (weatherPenalty > 0)
    penalties.push({
      code: "WEATHER_PREFERENCE",
      minutes: weatherPenalty,
      reason: `${MODE_DISPLAY_NAME[estimate.mode]} includes outdoor walking you prefer to avoid in this weather`,
    });
  const penaltyTotal = penalties.reduce((sum, penalty) => sum + penalty.minutes, 0);
  const effectiveMinutes = roundMinutes(rawMinutes + penaltyTotal);

  return {
    mode: estimate.mode,
    available: true,
    rawMinutes,
    effectiveMinutes,
    penalties,
    highlights,
  };
}

function buildTradeOffLine(
  winner: ModeScore,
  other: ModeScore,
  otherEstimate: ModeEstimate,
): string {
  const modeName = MODE_DISPLAY_NAME[other.mode];
  if (!other.available || other.rawMinutes === null || winner.rawMinutes === null) {
    const note = otherEstimate.unavailableReason?.trim();
    return note
      ? `${modeName} is unavailable (${lowerFirst(note.replace(/\.$/, ""))}).`
      : `${modeName} is not available right now.`;
  }

  const rawDiff = Math.round(other.rawMinutes - winner.rawMinutes);
  const firstPenalty = [...other.penalties].sort((a, b) => b.minutes - a.minutes)[0];

  if (rawDiff > 1) {
    const extra = firstPenalty ? `, and ${lowerFirst(firstPenalty.reason)}` : "";
    return `${modeName} takes about ${rawDiff} min longer (${formatWholeMinutes(other.rawMinutes)})${extra}.`;
  }

  if (rawDiff < -1 && firstPenalty) {
    return `${modeName} looks ${Math.abs(rawDiff)} min faster on paper (${formatWholeMinutes(other.rawMinutes)}), but ${lowerFirst(firstPenalty.reason)}.`;
  }

  if (firstPenalty) {
    return `${modeName} is similar in time (${formatWholeMinutes(other.rawMinutes)}), but ${lowerFirst(firstPenalty.reason)}.`;
  }

  return `${modeName} takes about ${formatWholeMinutes(other.rawMinutes)}.`;
}

function buildRecommendationCopy(
  winner: ModeScore,
  runnerUp: ModeScore | null,
  closeCall: boolean,
  degradedData: boolean,
): { headline: string; rationale: string } {
  const winnerRaw = winner.rawMinutes ?? 0;
  const winnerAction = MODE_ACTION_VERB[winner.mode];
  const winnerName = MODE_DISPLAY_NAME[winner.mode];

  let headline: string;
  if (closeCall && runnerUp && runnerUp.rawMinutes !== null) {
    headline = `Close call: ${winnerAction} (${formatWholeMinutes(winnerRaw)}) edges out ${MODE_DISPLAY_NAME[runnerUp.mode].toLowerCase()} (${formatWholeMinutes(runnerUp.rawMinutes)})`;
  } else {
    headline = `${winnerAction} — ${formatWholeMinutes(winnerRaw)}`;
  }

  let rationale: string;
  if (!runnerUp || runnerUp.rawMinutes === null) {
    rationale = `${winnerName} is the only available option right now at about ${formatWholeMinutes(winnerRaw)}.`;
  } else {
    const runnerNameLower = MODE_DISPLAY_NAME[runnerUp.mode].toLowerCase();
    const rawSaved = Math.round(runnerUp.rawMinutes - winnerRaw);
    const runnerPenalty = [...runnerUp.penalties].sort((a, b) => b.minutes - a.minutes)[0];

    if (closeCall) {
      if (runnerPenalty) {
        rationale = `${winnerName} (${formatWholeMinutes(winnerRaw)}) and ${runnerNameLower} (${formatWholeMinutes(runnerUp.rawMinutes)}) are nearly tied, but ${lowerFirst(runnerPenalty.reason)}.`;
      } else {
        rationale = `${winnerName} (${formatWholeMinutes(winnerRaw)}) and ${runnerNameLower} (${formatWholeMinutes(runnerUp.rawMinutes)}) take nearly the same time, so pick whichever feels more comfortable.`;
      }
    } else if (rawSaved >= 2) {
      const extra = runnerPenalty ? `, and ${lowerFirst(runnerPenalty.reason)}` : "";
      rationale = `${winnerName} saves about ${rawSaved} min over ${runnerNameLower} (${formatWholeMinutes(runnerUp.rawMinutes)})${extra}.`;
    } else if (runnerPenalty) {
      rationale = `${winnerName} (${formatWholeMinutes(winnerRaw)}) ranks ahead of ${runnerNameLower} (${formatWholeMinutes(runnerUp.rawMinutes)}). ${runnerPenalty.reason}.`;
    } else {
      rationale = `${winnerName} (${formatWholeMinutes(winnerRaw)}) offers the smoothest door-to-door trip compared with ${runnerNameLower} (${formatWholeMinutes(runnerUp.rawMinutes)}).`;
    }
  }

  if (degradedData) {
    rationale += " Conditions are uncertain, so treat times as approximate.";
  }

  return { headline, rationale };
}

/**
 * Pure, deterministic generalized-time decision engine for Walk-or-Wait.
 * Guarantees repeatability, monotonicity, zero magic sentinels, and plain-English explanations.
 */
export function scoreAndRecommend(
  estimates: readonly ModeEstimate[],
  overrides?: Partial<ScoringOptions>,
  alertJudgment?: AlertJudgment,
): CompareRecommendation {
  const options: ScoringOptions = { ...DEFAULT_SCORING_OPTIONS, ...overrides };
  const estimatesByMode = new Map<TravelMode, ModeEstimate>();
  for (const estimate of estimates) {
    estimatesByMode.set(estimate.mode, estimate);
  }

  const scores = estimates.map((estimate) => scoreSingleMode(estimate, options));
  const scoresByMode = new Map<TravelMode, ModeScore>();
  for (const score of scores) {
    scoresByMode.set(score.mode, score);
  }

  const uncertainTransit =
    alertJudgment?.status === "feed_degraded" ||
    (alertJudgment?.status === "assessed" && alertJudgment.probability >= 0.85);
  const degradedData =
    uncertainTransit ||
    estimates.some(
      (estimate) =>
        estimate.freshness.status === "stale" ||
        estimate.freshness.status === "scheduled" ||
        estimate.freshness.status === "estimated" ||
        (estimate.freshness.status === "unavailable" &&
          estimate.freshness.degradedReason !== "NO_SERVICE"),
    );

  const ranked = scores
    .filter(
      (score): score is ModeScore & { effectiveMinutes: number; rawMinutes: number } =>
        score.available && score.effectiveMinutes !== null && score.rawMinutes !== null,
    )
    .sort((a, b) => {
      if (a.effectiveMinutes !== b.effectiveMinutes) {
        return a.effectiveMinutes - b.effectiveMinutes;
      }
      const freshA =
        FRESHNESS_TIE_ORDER[estimatesByMode.get(a.mode)?.freshness.status ?? "unavailable"];
      const freshB =
        FRESHNESS_TIE_ORDER[estimatesByMode.get(b.mode)?.freshness.status ?? "unavailable"];
      if (freshA !== freshB) {
        return freshA - freshB;
      }
      if (a.rawMinutes !== b.rawMinutes) {
        return a.rawMinutes - b.rawMinutes;
      }
      return MODE_TIE_ORDER[a.mode] - MODE_TIE_ORDER[b.mode];
    });

  const winner = ranked[0] ?? null;
  const runnerUp = ranked[1] ?? null;

  if (!winner) {
    return {
      recommendedMode: null,
      runnerUpMode: null,
      confidence: "degraded",
      closeCall: false,
      degradedData: true,
      headline: "Unable to compare routes right now",
      rationale: "None of the travel providers returned an estimate. Please try again in a moment.",
      tradeOffs: [],
      scores,
    };
  }

  const margin = runnerUp
    ? roundMinutes(runnerUp.effectiveMinutes - winner.effectiveMinutes)
    : null;
  const closeCall = margin !== null && margin <= options.closeCallMarginMinutes;

  const winnerFreshness = estimatesByMode.get(winner.mode)?.freshness.status ?? "unavailable";
  let confidence: DecisionConfidence;
  if (uncertainTransit || (degradedData && winnerFreshness !== "live")) {
    confidence = "degraded";
  } else if (closeCall) {
    confidence = "close_call";
  } else if (degradedData) {
    confidence = "degraded";
  } else {
    confidence = "clear";
  }

  const { headline, rationale } = buildRecommendationCopy(
    winner,
    runnerUp,
    closeCall,
    degradedData,
  );

  // Build plain-language trade-offs for every non-winning mode in predictable order
  const tradeOffs: string[] = [];
  for (const mode of ["walk", "transit", "drive"] as const) {
    if (mode === winner.mode) {
      continue;
    }
    const estimate = estimatesByMode.get(mode);
    const score = scoresByMode.get(mode);
    if (estimate && score) {
      tradeOffs.push(buildTradeOffLine(winner, score, estimate));
    }
  }

  return {
    recommendedMode: winner.mode,
    ...(alertJudgment ? { alertJudgment } : {}),
    runnerUpMode: runnerUp?.mode ?? null,
    confidence,
    closeCall,
    degradedData,
    headline,
    rationale,
    tradeOffs,
    scores,
  };
}
