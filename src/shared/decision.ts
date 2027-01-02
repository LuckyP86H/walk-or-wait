import type {
  AlertJudgment,
  ComparePreferences,
  CompareRecommendation,
  DecisionConfidence,
  FreshnessStatus,
  LatLng,
  ModeEstimate,
  ModeScore,
  RecommendationDataBasis,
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

function formatDurationOrRange(
  rawMinutes: number,
  minMinutes?: number,
  maxMinutes?: number,
): string {
  if (
    typeof minMinutes === "number" &&
    typeof maxMinutes === "number" &&
    Math.round(minMinutes) < Math.round(maxMinutes)
  ) {
    return `${Math.round(minMinutes)}–${Math.round(maxMinutes)} min`;
  }
  return formatWholeMinutes(rawMinutes);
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

function isSimulatedEstimate(estimate: ModeEstimate): boolean {
  return (
    estimate.freshness.source === "demo_fixture" ||
    estimate.freshness.degradedReason === "DEMO_MODE"
  );
}

/**
 * Deterministic uncertainty bounds satisfying minMinutes <= rawMinutes <= maxMinutes.
 * Clean live walking and unpenalized direct live transit keep a tight exact range (min === raw === max).
 */
function computeUncertaintyBounds(
  estimate: ModeEstimate,
  rawMinutes: number,
  worstAlert: "severe" | "major" | "minor" | "info" | null,
): { minMinutes: number; maxMinutes: number } {
  let minus = 0;
  let plus = 0;

  if (estimate.freshness.status === "estimated") {
    const spread = Math.max(1, Math.round(rawMinutes * 0.15));
    minus += spread;
    plus += Math.max(2, spread);
  } else if (estimate.freshness.status === "scheduled") {
    minus += 2;
    plus += 5;
  } else if (estimate.freshness.status === "stale") {
    minus += 1;
    plus += 4;
  }

  if (isSimulatedEstimate(estimate)) {
    minus = Math.max(minus, 1);
    plus = Math.max(plus, 2);
  }

  if (estimate.mode === "transit") {
    if (estimate.bunched) {
      plus += 6;
    }
    if (worstAlert === "severe") {
      plus += 15;
    } else if (worstAlert === "major") {
      plus += 8;
    }
    const transfers = Math.max(0, Math.floor(estimate.transferCount ?? 0));
    if (transfers > 0) {
      plus += Math.min(6, transfers * 2);
    }
  }

  if (estimate.mode === "drive") {
    const parkingBuffer = Math.max(0, estimate.parkingBufferMinutes ?? 0);
    if (parkingBuffer > 0) {
      minus += Math.min(2, Math.floor(parkingBuffer / 2));
      plus += Math.min(5, Math.max(2, Math.round(parkingBuffer * 0.5)));
    }
    const trafficDelay = estimate.trafficDelayMinutes ?? 0;
    if (trafficDelay >= 10) {
      minus += 1;
      plus += Math.min(6, Math.round(trafficDelay * 0.3));
    }
  }

  const floorRaw = Math.floor(rawMinutes);
  const ceilRaw = Math.ceil(rawMinutes);
  const minFloor = Math.min(1, rawMinutes);

  let minMinutes =
    minus === 0
      ? rawMinutes
      : Math.max(minFloor, Math.min(floorRaw, Math.floor(rawMinutes - minus)));
  let maxMinutes = plus === 0 ? rawMinutes : Math.max(ceilRaw, Math.ceil(rawMinutes + plus));

  if (typeof estimate.minMinutes === "number" && Number.isFinite(estimate.minMinutes)) {
    minMinutes = Math.max(minFloor, Math.min(minMinutes, rawMinutes, estimate.minMinutes));
  }
  if (typeof estimate.maxMinutes === "number" && Number.isFinite(estimate.maxMinutes)) {
    maxMinutes = Math.max(maxMinutes, rawMinutes, estimate.maxMinutes);
  }

  return {
    minMinutes: roundMinutes(Math.min(minMinutes, rawMinutes)),
    maxMinutes: roundMinutes(Math.max(maxMinutes, rawMinutes)),
  };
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
  const worstAlert =
    estimate.mode === "transit" ? highestAlertSeverity(estimate.activeAlerts) : null;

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
    if (costPenalty > 0) {
      penalties.push({
        code: "TRIP_COST",
        minutes: costPenalty,
        reason: `${MODE_DISPLAY_NAME[estimate.mode]} costs CAD $${cost.toFixed(2)} at your entered price`,
      });
    }
  }

  const walking =
    estimate.mode === "walk"
      ? rawMinutes
      : estimate.legs.reduce((n, leg) => n + (leg.kind === "walk" ? leg.durationMinutes : 0), 0);
  const weatherPenalty =
    walking > 0 && options.weatherWalkingWeight
      ? roundMinutes(walking * options.weatherWalkingWeight)
      : 0;
  if (weatherPenalty > 0) {
    penalties.push({
      code: "WEATHER_PREFERENCE",
      minutes: weatherPenalty,
      reason: `${MODE_DISPLAY_NAME[estimate.mode]} includes outdoor walking you prefer to avoid in this weather`,
    });
  }

  const { minMinutes, maxMinutes } = computeUncertaintyBounds(estimate, rawMinutes, worstAlert);
  const penaltyTotal = penalties.reduce((sum, penalty) => sum + penalty.minutes, 0);
  const effectiveMinutes = roundMinutes(rawMinutes + penaltyTotal);

  return {
    mode: estimate.mode,
    available: true,
    rawMinutes,
    minMinutes,
    maxMinutes,
    effectiveMinutes,
    penalties,
    highlights,
  };
}

function determineDataBasis(
  estimates: readonly ModeEstimate[],
  hasOutage: boolean,
  alertJudgment?: AlertJudgment,
): RecommendationDataBasis {
  const usable = estimates.filter(isUsableEstimate);
  if (usable.length === 0) {
    return estimates.some(isSimulatedEstimate) ? "simulated" : "estimated";
  }

  const simulatedCount = usable.filter(isSimulatedEstimate).length;
  if (simulatedCount === usable.length) {
    return "simulated";
  }
  if (simulatedCount > 0) {
    return "mixed";
  }

  const liveCount = usable.filter((estimate) => estimate.freshness.status === "live").length;
  if (liveCount === 0) {
    return "estimated";
  }
  if (
    liveCount === usable.length &&
    !hasOutage &&
    alertJudgment?.status !== "feed_degraded" &&
    !(alertJudgment?.status === "assessed" && alertJudgment.probability >= 0.85)
  ) {
    return "live";
  }
  return "mixed";
}

function buildLimitations(
  estimates: readonly ModeEstimate[],
  dataBasis: RecommendationDataBasis,
  rangesOverlap: boolean,
  alertJudgment?: AlertJudgment,
): string[] {
  const notes: string[] = [];
  const pushUnique = (line: string) => {
    if (notes.length < 3 && !notes.includes(line)) {
      notes.push(line);
    }
  };

  if (dataBasis === "simulated") {
    pushUnique("Sample GTA times shown — live routing API key is not configured yet.");
  } else if (
    estimates.some((estimate) => isUsableEstimate(estimate) && isSimulatedEstimate(estimate))
  ) {
    pushUnique("Some options use sample GTA times, not live routing.");
  }

  if (alertJudgment?.status === "assessed" && alertJudgment.probability >= 0.85) {
    pushUnique("A live service alert is very likely to affect this transit trip.");
  }

  const transit = estimates.find((estimate) => estimate.mode === "transit");
  if (transit && isUsableEstimate(transit)) {
    if (transit.freshness.status === "scheduled") {
      if (transit.freshness.degradedReason === "SUBWAY_NO_LIVE") {
        pushUnique(
          "Live subway tracking is unavailable on this line; transit times come from the published schedule.",
        );
      } else {
        pushUnique(
          "Live vehicle tracking is unavailable; transit times come from the published schedule.",
        );
      }
    } else if (transit.freshness.status === "stale") {
      if (transit.freshness.degradedReason === "FEED_FLAP_LKG") {
        pushUnique(
          "Live transit feed briefly dropped; showing the last confirmed arrival snapshot.",
        );
      } else {
        pushUnique("Live transit arrival data is delayed, so wait times may shift.");
      }
    }
  } else if (
    transit &&
    transit.freshness.status === "unavailable" &&
    transit.freshness.degradedReason !== "NO_SERVICE"
  ) {
    pushUnique("Transit routing did not respond in time, so transit is excluded.");
  }

  const walk = estimates.find((estimate) => estimate.mode === "walk");
  if (walk && isUsableEstimate(walk) && walk.freshness.status === "estimated") {
    pushUnique("Walking time is an approximate estimate while live routing is unavailable.");
  }

  const drive = estimates.find((estimate) => estimate.mode === "drive");
  if (drive && drive.freshness.status === "unavailable") {
    if (drive.freshness.degradedReason === "QUOTA_SHED_TRAFFIC") {
      pushUnique("Live driving traffic is temporarily unavailable.");
    } else if (drive.freshness.degradedReason !== "NO_SERVICE") {
      pushUnique("Driving times are unavailable right now.");
    }
  }

  if (alertJudgment?.status === "feed_degraded") {
    pushUnique("Live TTC service alerts could not be checked right now.");
  }

  if (rangesOverlap) {
    pushUnique("Top options overlap in likely arrival time, so either could be faster.");
  }

  if (drive && isUsableEstimate(drive) && (drive.parkingBufferMinutes ?? 0) > 0) {
    pushUnique(
      `Driving estimate includes a ${Math.round(drive.parkingBufferMinutes ?? 0)}-min parking buffer.`,
    );
  }

  return notes;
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
  const otherTime = formatDurationOrRange(other.rawMinutes, other.minMinutes, other.maxMinutes);

  if (rawDiff > 1) {
    const extra = firstPenalty ? `, and ${lowerFirst(firstPenalty.reason)}` : "";
    return `${modeName} takes about ${rawDiff} min longer (${otherTime})${extra}.`;
  }

  if (rawDiff < -1 && firstPenalty) {
    return `${modeName} looks ${Math.abs(rawDiff)} min faster on paper (${otherTime}), but ${lowerFirst(firstPenalty.reason)}.`;
  }

  if (firstPenalty) {
    return `${modeName} is similar in time (${otherTime}), but ${lowerFirst(firstPenalty.reason)}.`;
  }

  return `${modeName} takes about ${otherTime}.`;
}

function buildRecommendationCopy(
  winner: ModeScore,
  runnerUp: ModeScore | null,
  closeCall: boolean,
  rangesOverlap: boolean,
): { headline: string; rationale: string } {
  const winnerRaw = winner.rawMinutes ?? 0;
  const winnerAction = MODE_ACTION_VERB[winner.mode];
  const winnerName = MODE_DISPLAY_NAME[winner.mode];
  const winnerTime = formatDurationOrRange(winnerRaw, winner.minMinutes, winner.maxMinutes);

  // Ultra-short scannable headline; confidence badge surfaces "Close call" / "Limited live data".
  const headline = `${winnerAction} · ${winnerTime}`;

  if (!runnerUp || runnerUp.rawMinutes === null) {
    return {
      headline,
      rationale: `${winnerName} is the only available option right now at ${winnerTime}.`,
    };
  }

  const runnerNameLower = MODE_DISPLAY_NAME[runnerUp.mode].toLowerCase();
  const runnerTime = formatDurationOrRange(
    runnerUp.rawMinutes,
    runnerUp.minMinutes,
    runnerUp.maxMinutes,
  );
  const rawSaved = Math.round(runnerUp.rawMinutes - winnerRaw);
  const runnerPenalty = [...runnerUp.penalties].sort((a, b) => b.minutes - a.minutes)[0];

  if (closeCall) {
    if (runnerPenalty) {
      return {
        headline,
        rationale: `Nearly tied with ${runnerNameLower} (${runnerTime}), though ${lowerFirst(runnerPenalty.reason)}.`,
      };
    }
    return {
      headline,
      rationale: `Nearly tied with ${runnerNameLower} (${runnerTime}), so pick whichever feels easiest.`,
    };
  }

  if (rangesOverlap) {
    if (runnerPenalty) {
      return {
        headline,
        rationale: `Slightly ahead of ${runnerNameLower} (${runnerTime}), though ${lowerFirst(runnerPenalty.reason)}.`,
      };
    }
    return {
      headline,
      rationale: `Likely faster than ${runnerNameLower} (${runnerTime}), though their time ranges overlap.`,
    };
  }

  if (rawSaved >= 2) {
    if (
      runnerPenalty &&
      (runnerPenalty.code === "TRANSIT_BUNCHING" ||
        runnerPenalty.code === "TRANSIT_ALERT_MAJOR" ||
        runnerPenalty.code === "TRANSIT_ALERT_SEVERE")
    ) {
      return {
        headline,
        rationale: `${winnerName} saves about ${rawSaved} min over ${runnerNameLower} and avoids active transit delays.`,
      };
    }
    return {
      headline,
      rationale: `${winnerName} saves about ${rawSaved} min over ${runnerNameLower} (${runnerTime}).`,
    };
  }

  if (runnerPenalty) {
    if (runnerPenalty.code === "TRIP_COST" || runnerPenalty.code === "WEATHER_PREFERENCE") {
      return {
        headline,
        rationale: `Better fit than ${runnerNameLower} (${runnerTime}) — ${lowerFirst(runnerPenalty.reason)}.`,
      };
    }
    return {
      headline,
      rationale: `More dependable than ${runnerNameLower} (${runnerTime}) — ${lowerFirst(runnerPenalty.reason)}.`,
    };
  }

  return {
    headline,
    rationale: `Fastest door-to-door trip compared with ${runnerNameLower} (${runnerTime}).`,
  };
}

/**
 * Pure, deterministic generalized-time decision engine for Walk-or-Wait.
 * Guarantees repeatability, monotonicity, honest uncertainty ranges, calibrated confidence,
 * zero magic sentinels, and concise plain-English explanations.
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
  const hasOutage = estimates.some(
    (estimate) =>
      estimate.freshness.status === "unavailable" &&
      estimate.freshness.degradedReason !== "NO_SERVICE",
  );
  const degradedData =
    uncertainTransit ||
    hasOutage ||
    estimates.some(
      (estimate) =>
        estimate.freshness.status === "stale" ||
        estimate.freshness.status === "scheduled" ||
        estimate.freshness.status === "estimated",
    );

  const dataBasis = determineDataBasis(estimates, hasOutage, alertJudgment);

  const ranked = scores
    .filter(
      (
        score,
      ): score is ModeScore & {
        effectiveMinutes: number;
        rawMinutes: number;
        minMinutes: number;
        maxMinutes: number;
      } =>
        score.available &&
        score.effectiveMinutes !== null &&
        score.rawMinutes !== null &&
        typeof score.minMinutes === "number" &&
        typeof score.maxMinutes === "number",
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
      dataBasis,
      limitations: buildLimitations(estimates, dataBasis, false, alertJudgment),
      ...(alertJudgment ? { alertJudgment } : {}),
      closeCall: false,
      degradedData: true,
      headline: "No routes available",
      rationale: "None of the travel providers returned an estimate. Please try again in a moment.",
      tradeOffs: [],
      scores,
    };
  }

  const margin = runnerUp
    ? roundMinutes(runnerUp.effectiveMinutes - winner.effectiveMinutes)
    : null;
  const closeCall = margin !== null && margin <= options.closeCallMarginMinutes;
  const rangesOverlap =
    runnerUp !== null &&
    runnerUp.minMinutes <= winner.maxMinutes &&
    winner.minMinutes <= runnerUp.maxMinutes;

  const winnerEstimate = estimatesByMode.get(winner.mode);
  const winnerIsLive =
    winnerEstimate !== undefined &&
    winnerEstimate.freshness.status === "live" &&
    !isSimulatedEstimate(winnerEstimate);

  // Strict confidence calibration: NEVER return "clear" when dataBasis !== "live"
  // or when the winner/runner-up uncertainty ranges overlap.
  let confidence: DecisionConfidence;
  if (uncertainTransit || !winnerIsLive) {
    confidence = closeCall || rangesOverlap ? "close_call" : "degraded";
  } else if (closeCall || rangesOverlap) {
    confidence = "close_call";
  } else if (dataBasis !== "live" || degradedData) {
    confidence = "degraded";
  } else {
    confidence = "clear";
  }

  const copy = buildRecommendationCopy(winner, runnerUp, closeCall, rangesOverlap);
  const headline = copy.headline;
  // Disclose the winner's own reliability penalty: a disrupted winner must
  // not read as an unqualified saving.
  const winnerReliabilityPenalty = [...winner.penalties]
    .filter((penalty) =>
      [
        "TRANSIT_ALERT_SEVERE",
        "TRANSIT_ALERT_MAJOR",
        "TRANSIT_BUNCHING",
        "TRANSIT_STALE_FEED",
        "TRANSIT_SCHEDULED_ONLY",
        "ESTIMATED_FALLBACK",
      ].includes(penalty.code),
    )
    .sort((a, b) => b.minutes - a.minutes)[0];
  const rationale = winnerReliabilityPenalty
    ? `${copy.rationale.replace(/\.$/, "")} — note ${lowerFirst(winnerReliabilityPenalty.reason)}.`
    : copy.rationale;
  const limitations = buildLimitations(estimates, dataBasis, rangesOverlap, alertJudgment);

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
    dataBasis,
    limitations,
    closeCall,
    degradedData,
    headline,
    rationale,
    tradeOffs,
    scores,
  };
}
