import type { ScoringOptions } from "../../src/shared/decision.ts";
import type {
  AlertJudgment,
  DecisionConfidence,
  ModeEstimate,
  RecommendationDataBasis,
  TransitAlertSummary,
  TravelMode,
} from "../../src/shared/types.ts";

export interface GoldenScenario {
  id: string;
  name: string;
  category:
    | "ttc_core"
    | "go_regional"
    | "viva_york"
    | "degraded_alerts"
    | "edge_cases"
    | "preferences"
    | "trustworthiness";
  estimates: ModeEstimate[];
  options?: Partial<ScoringOptions>;
  alertJudgment?: AlertJudgment;
  expectedWinner: TravelMode | null;
  forbiddenWinners: TravelMode[];
  expectedCloseCall?: boolean;
  expectedDegradedData?: boolean;
  expectedConfidence?: DecisionConfidence;
  expectedDataBasis?: RecommendationDataBasis;
  minLimitationsCount?: number;
}

const NOW = "2026-12-31T13:30:00.000Z";
const STALE_TIME = "2026-12-31T13:26:00.000Z";

function liveEstimate(partial: Partial<ModeEstimate> & Pick<ModeEstimate, "mode">): ModeEstimate {
  return {
    status: "available",
    doorToDoorMinutes: 15,
    distanceMeters: 1200,
    freshness: {
      status: "live",
      source: "google_routes",
      observedAt: NOW,
      ageSec: 10,
    },
    legs: [],
    ...partial,
  };
}

function unavailableEstimate(
  mode: TravelMode,
  degradedReason: "NO_SERVICE" | "FEED_TIMEOUT" | "UPSTREAM_5XX" | "QUOTA_SHED_TRAFFIC",
  reason: string,
): ModeEstimate {
  return {
    mode,
    status: "unavailable",
    doorToDoorMinutes: null,
    distanceMeters: null,
    freshness: {
      status: "unavailable",
      source: mode === "transit" ? "ttc_gtfsrt" : "google_routes",
      observedAt: NOW,
      ageSec: 0,
      degradedReason,
    },
    legs: [],
    unavailableReason: reason,
  };
}

function makeAlert(
  severity: TransitAlertSummary["severity"],
  route: string,
  headline: string,
  agency: TransitAlertSummary["agency"] = "TTC",
): TransitAlertSummary {
  return {
    id: `alert-${route}-${severity}`,
    agency,
    severity,
    headline,
    affectedRoutes: [route],
    observedAt: NOW,
  };
}

/**
 * 28 curated Greater Toronto Area (GTA) commute scenarios verifying
 * deterministic ranking, reliability penalties, degraded states, and edge cases.
 */
export const GOLDEN_SCENARIOS: readonly GoldenScenario[] = [
  // --- Category 1: Core TTC Downtown & Surface Scenarios ---
  {
    id: "G-01",
    name: "Union -> Eaton Centre: short live TTC 504/Line 1 beats walk & downtown parking",
    category: "ttc_core",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 15, distanceMeters: 1200 }),
      liveEstimate({ mode: "transit", doorToDoorMinutes: 10, waitMinutes: 2, transferCount: 0 }),
      liveEstimate({ mode: "drive", doorToDoorMinutes: 21, parkingBufferMinutes: 7 }),
    ],
    expectedWinner: "transit",
    forbiddenWinners: ["drive"],
    expectedCloseCall: false,
    expectedConfidence: "clear",
  },
  {
    id: "G-02",
    name: "Queen West bunched 501 streetcar -> Walk beats bunched transit and parking",
    category: "ttc_core",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 15, distanceMeters: 1250 }),
      liveEstimate({
        mode: "transit",
        doorToDoorMinutes: 24,
        waitMinutes: 16,
        bunched: true,
        transferCount: 0,
      }),
      liveEstimate({ mode: "drive", doorToDoorMinutes: 24, parkingBufferMinutes: 7 }),
    ],
    expectedWinner: "walk",
    forbiddenWinners: ["transit"],
    expectedCloseCall: false,
  },
  {
    id: "G-03",
    name: "Dominance sanity: 10-min walk strictly beats 45-min bus",
    category: "ttc_core",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 10, distanceMeters: 800 }),
      liveEstimate({ mode: "transit", doorToDoorMinutes: 45, waitMinutes: 25, transferCount: 1 }),
      liveEstimate({ mode: "drive", doorToDoorMinutes: 18, parkingBufferMinutes: 6 }),
    ],
    expectedWinner: "walk",
    forbiddenWinners: ["transit", "drive"],
    expectedCloseCall: false,
  },
  {
    id: "G-04",
    name: "King & Spadina -> Financial District: 8-min walk beats 9-min streetcar with bunching",
    category: "ttc_core",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 8, distanceMeters: 640 }),
      liveEstimate({ mode: "transit", doorToDoorMinutes: 9, bunched: true, transferCount: 0 }),
      liveEstimate({ mode: "drive", doorToDoorMinutes: 15, parkingBufferMinutes: 8 }),
    ],
    expectedWinner: "walk",
    forbiddenWinners: ["transit", "drive"],
    expectedCloseCall: false,
  },
  {
    id: "G-05",
    name: "Short downtown walk (14m) vs direct TTC (15m) -> close call favoring walk",
    category: "ttc_core",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 14, distanceMeters: 1120 }),
      liveEstimate({ mode: "transit", doorToDoorMinutes: 15, waitMinutes: 4, transferCount: 0 }),
      liveEstimate({ mode: "drive", doorToDoorMinutes: 23, parkingBufferMinutes: 6 }),
    ],
    expectedWinner: "walk",
    forbiddenWinners: ["drive"],
    expectedCloseCall: true,
    expectedConfidence: "close_call",
  },
  {
    id: "G-06",
    name: "St. George -> Broadview: Line 2 subway (12m) beats 35m walk & rush-hour drive",
    category: "ttc_core",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 35, distanceMeters: 2800 }),
      liveEstimate({ mode: "transit", doorToDoorMinutes: 12, waitMinutes: 3, transferCount: 0 }),
      liveEstimate({
        mode: "drive",
        doorToDoorMinutes: 23,
        trafficDelayMinutes: 7,
        parkingBufferMinutes: 5,
      }),
    ],
    expectedWinner: "transit",
    forbiddenWinners: ["walk"],
    expectedCloseCall: false,
  },
  {
    id: "G-07",
    name: "Two-transfer crosstown TTC (24m + 2 transfers = 30m) loses to 22m walk",
    category: "ttc_core",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 22, distanceMeters: 1760 }),
      liveEstimate({ mode: "transit", doorToDoorMinutes: 24, transferCount: 2 }),
      liveEstimate({ mode: "drive", doorToDoorMinutes: 31, parkingBufferMinutes: 6 }),
    ],
    expectedWinner: "walk",
    forbiddenWinners: ["transit", "drive"],
    expectedCloseCall: false,
  },
  {
    id: "G-08",
    name: "Long 40-min walk incurs fatigue buffer (+3m -> 43m) so clean 32m TTC wins easily",
    category: "ttc_core",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 40, distanceMeters: 3200 }),
      liveEstimate({ mode: "transit", doorToDoorMinutes: 32, transferCount: 1 }),
      liveEstimate({ mode: "drive", doorToDoorMinutes: 42, parkingBufferMinutes: 8 }),
    ],
    expectedWinner: "transit",
    forbiddenWinners: ["walk"],
    expectedCloseCall: false,
  },

  // --- Category 2: GO Transit Regional Corridors ---
  {
    id: "G-09",
    name: "Square One -> Union Station: GO Route 21 express (38m) beats Gardiner traffic + parking",
    category: "go_regional",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 330, distanceMeters: 27400 }),
      liveEstimate({ mode: "transit", doorToDoorMinutes: 38, waitMinutes: 6, transferCount: 0 }),
      liveEstimate({
        mode: "drive",
        doorToDoorMinutes: 53,
        trafficDelayMinutes: 14,
        parkingBufferMinutes: 7,
      }),
    ],
    expectedWinner: "transit",
    forbiddenWinners: ["walk", "drive"],
    expectedCloseCall: false,
  },
  {
    id: "G-10",
    name: "Oakville GO -> Union Station: Lakeshore West train (36m) decisively beats QEW drive",
    category: "go_regional",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 420, distanceMeters: 35000 }),
      liveEstimate({ mode: "transit", doorToDoorMinutes: 36, waitMinutes: 5, transferCount: 0 }),
      liveEstimate({
        mode: "drive",
        doorToDoorMinutes: 60,
        trafficDelayMinutes: 18,
        parkingBufferMinutes: 8,
      }),
    ],
    expectedWinner: "transit",
    forbiddenWinners: ["walk", "drive"],
    expectedCloseCall: false,
  },
  {
    id: "G-11",
    name: "Off-peak suburban Mississauga -> Markham: clear highway drive beats 2-transfer GO/YRT",
    category: "go_regional",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 460, distanceMeters: 38000 }),
      liveEstimate({ mode: "transit", doorToDoorMinutes: 78, transferCount: 2 }),
      liveEstimate({ mode: "drive", doorToDoorMinutes: 35, parkingBufferMinutes: 3 }),
    ],
    expectedWinner: "drive",
    forbiddenWinners: ["walk", "transit"],
    expectedCloseCall: false,
  },
  {
    id: "G-12",
    name: "GO train with major signal delay (+8m) loses to fast off-peak drive",
    category: "go_regional",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 280, distanceMeters: 22000 }),
      liveEstimate({
        mode: "transit",
        doorToDoorMinutes: 40,
        transferCount: 0,
        activeAlerts: [makeAlert("major", "LW", "Lakeshore West signal delay of 10-15 min.", "GO")],
      }),
      liveEstimate({ mode: "drive", doorToDoorMinutes: 40, parkingBufferMinutes: 4 }),
    ],
    expectedWinner: "drive",
    forbiddenWinners: ["walk", "transit"],
    expectedCloseCall: false,
  },

  // --- Category 3: VIVA / York Region Transit Corridors ---
  {
    id: "G-13",
    name: "Finch -> Richmond Hill Centre: VIVA Blue rapidway (21m) beats Yonge St congestion",
    category: "viva_york",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 112, distanceMeters: 8900 }),
      liveEstimate({ mode: "transit", doorToDoorMinutes: 21, waitMinutes: 4, transferCount: 0 }),
      liveEstimate({
        mode: "drive",
        doorToDoorMinutes: 29,
        trafficDelayMinutes: 6,
        parkingBufferMinutes: 3,
      }),
    ],
    expectedWinner: "transit",
    forbiddenWinners: ["walk", "drive"],
    expectedCloseCall: false,
  },
  {
    id: "G-14",
    name: "Finch -> Vaughan Metropolitan Centre: close call between VIVA Orange + Line 1 vs Drive",
    category: "viva_york",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 130, distanceMeters: 10500 }),
      liveEstimate({ mode: "transit", doorToDoorMinutes: 26, transferCount: 1 }),
      liveEstimate({ mode: "drive", doorToDoorMinutes: 27, parkingBufferMinutes: 4 }),
    ],
    expectedWinner: "drive",
    forbiddenWinners: ["walk"],
    expectedCloseCall: true,
    expectedConfidence: "close_call",
  },
  {
    id: "G-15",
    name: "Late-evening Vaughan residential trip (35m YRT headway) -> Drive wins clearly",
    category: "viva_york",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 72, distanceMeters: 5800 }),
      liveEstimate({ mode: "transit", doorToDoorMinutes: 48, waitMinutes: 35, transferCount: 0 }),
      liveEstimate({ mode: "drive", doorToDoorMinutes: 14, parkingBufferMinutes: 2 }),
    ],
    expectedWinner: "drive",
    forbiddenWinners: ["walk", "transit"],
    expectedCloseCall: false,
  },

  // --- Category 4: Degraded Feeds, Stale Data & Transit Alerts ---
  {
    id: "G-16",
    name: "Line 1 severe shuttle-bus disruption (+18m penalty) -> 18-min walk beats 9-min nominal subway",
    category: "degraded_alerts",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 18, distanceMeters: 1450 }),
      liveEstimate({
        mode: "transit",
        doorToDoorMinutes: 9,
        transferCount: 0,
        activeAlerts: [
          makeAlert(
            "severe",
            "1",
            "Line 1: No subway service St George to St Andrew; shuttle buses operating.",
          ),
        ],
      }),
      liveEstimate({ mode: "drive", doorToDoorMinutes: 23, parkingBufferMinutes: 7 }),
    ],
    expectedWinner: "walk",
    forbiddenWinners: ["transit"],
    expectedCloseCall: false,
  },
  {
    id: "G-17",
    name: "Bloor-Yonge -> Broadview degraded Line 2 (scheduled only) -> live Drive beats uncertain subway",
    category: "degraded_alerts",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 27, distanceMeters: 2200 }),
      liveEstimate({
        mode: "transit",
        doorToDoorMinutes: 12,
        freshness: {
          status: "scheduled",
          source: "google_routes",
          observedAt: NOW,
          ageSec: 0,
          degradedReason: "SUBWAY_NO_LIVE",
        },
      }),
      liveEstimate({ mode: "drive", doorToDoorMinutes: 12, parkingBufferMinutes: 3 }),
    ],
    expectedWinner: "drive",
    forbiddenWinners: ["walk"],
    expectedCloseCall: true,
    expectedDegradedData: true,
    expectedConfidence: "close_call",
  },
  {
    id: "G-18",
    name: "Stale TTC surface feed (>60s old, +4m caution) tips 14m bus behind 15m live walk",
    category: "degraded_alerts",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 15, distanceMeters: 1200 }),
      liveEstimate({
        mode: "transit",
        doorToDoorMinutes: 14,
        freshness: {
          status: "stale",
          source: "ttc_gtfsrt",
          observedAt: STALE_TIME,
          ageSec: 240,
          degradedReason: "FEED_FLAP_LKG",
        },
      }),
      liveEstimate({ mode: "drive", doorToDoorMinutes: 22, parkingBufferMinutes: 6 }),
    ],
    expectedWinner: "walk",
    forbiddenWinners: ["drive"],
    expectedCloseCall: true,
    expectedDegradedData: true,
    expectedConfidence: "close_call",
  },
  {
    id: "G-19",
    name: "Minor elevator alert (info/minor) does NOT penalize rapid subway over slow drive",
    category: "degraded_alerts",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 45, distanceMeters: 3600 }),
      liveEstimate({
        mode: "transit",
        doorToDoorMinutes: 14,
        activeAlerts: [makeAlert("info", "2", "Elevator out of service at Broadview Station.")],
      }),
      liveEstimate({ mode: "drive", doorToDoorMinutes: 28, parkingBufferMinutes: 6 }),
    ],
    expectedWinner: "transit",
    forbiddenWinners: ["walk", "drive"],
    expectedCloseCall: false,
  },
  {
    id: "G-20",
    name: "Haversine fallback walk (estimated) + TTC down + Drive unavailable -> still returns walk honestly",
    category: "degraded_alerts",
    estimates: [
      liveEstimate({
        mode: "walk",
        doorToDoorMinutes: 16,
        distanceMeters: 1280,
        freshness: {
          status: "estimated",
          source: "haversine_fallback",
          observedAt: NOW,
          ageSec: 0,
          degradedReason: "UPSTREAM_5XX",
        },
      }),
      unavailableEstimate("transit", "FEED_TIMEOUT", "Live transit feed timed out"),
      unavailableEstimate("drive", "QUOTA_SHED_TRAFFIC", "Live driving traffic temporarily paused"),
    ],
    expectedWinner: "walk",
    forbiddenWinners: ["transit", "drive"],
    expectedCloseCall: false,
    expectedDegradedData: true,
    expectedConfidence: "degraded",
  },
  {
    id: "G-21",
    name: "Drive quota-shed (unavailable) while Walk & Transit healthy -> compares Walk vs Transit cleanly",
    category: "degraded_alerts",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 24, distanceMeters: 1920 }),
      liveEstimate({ mode: "transit", doorToDoorMinutes: 13, transferCount: 0 }),
      unavailableEstimate("drive", "QUOTA_SHED_TRAFFIC", "Driving traffic temporarily unavailable"),
    ],
    expectedWinner: "transit",
    forbiddenWinners: ["drive"],
    expectedDegradedData: true,
    expectedConfidence: "degraded",
  },

  // --- Category 5: Overnight, Blackout & Tie-Break Edge Cases ---
  {
    id: "G-22",
    name: "Overnight 2:30 AM zero transit (NO_SERVICE) -> Drive wins with clear confidence (not degraded error)",
    category: "edge_cases",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 42, distanceMeters: 3360 }),
      unavailableEstimate("transit", "NO_SERVICE", "No scheduled transit service right now"),
      liveEstimate({ mode: "drive", doorToDoorMinutes: 14, parkingBufferMinutes: 3 }),
    ],
    expectedWinner: "drive",
    forbiddenWinners: ["transit", "walk"],
    expectedDegradedData: false,
    expectedConfidence: "clear",
  },
  {
    id: "G-23",
    name: "Total upstream blackout (all 3 modes unavailable) -> recommendedMode is null, never crashes",
    category: "edge_cases",
    estimates: [
      unavailableEstimate("walk", "UPSTREAM_5XX", "Routing unavailable"),
      unavailableEstimate("transit", "FEED_TIMEOUT", "Transit unavailable"),
      unavailableEstimate("drive", "UPSTREAM_5XX", "Driving unavailable"),
    ],
    expectedWinner: null,
    forbiddenWinners: ["walk", "transit", "drive"],
    expectedDegradedData: true,
    expectedConfidence: "degraded",
  },
  {
    id: "G-24",
    name: "Exact effective-time tie (Walk 15m live vs Transit 15m live) -> deterministic tie-break favors Walk",
    category: "edge_cases",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 15, distanceMeters: 1200 }),
      liveEstimate({ mode: "transit", doorToDoorMinutes: 15, transferCount: 0 }),
      liveEstimate({ mode: "drive", doorToDoorMinutes: 23, parkingBufferMinutes: 5 }),
    ],
    expectedWinner: "walk",
    forbiddenWinners: ["drive"],
    expectedCloseCall: true,
    expectedConfidence: "close_call",
  },
  {
    id: "G-25",
    name: "Effective-time tie where live Walk beats scheduled Transit via freshness tie-breaker",
    category: "edge_cases",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 15, distanceMeters: 1200 }),
      liveEstimate({
        mode: "transit",
        doorToDoorMinutes: 12,
        freshness: {
          status: "scheduled",
          source: "google_routes",
          observedAt: NOW,
          ageSec: 0,
        },
      }),
    ],
    expectedWinner: "walk",
    forbiddenWinners: ["drive"],
    expectedCloseCall: true,
    expectedDegradedData: true,
  },

  // --- Category 6: User Preference Sensitivity ---
  {
    id: "G-26",
    name: "Zero parking buffer (dedicated driveway/dropoff) flips Drive (11m + 0m) ahead of Transit (15m)",
    category: "preferences",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 28, distanceMeters: 2240 }),
      liveEstimate({ mode: "transit", doorToDoorMinutes: 15, transferCount: 0 }),
      liveEstimate({ mode: "drive", doorToDoorMinutes: 11, parkingBufferMinutes: 0 }),
    ],
    expectedWinner: "drive",
    forbiddenWinners: ["walk", "transit"],
    expectedCloseCall: false,
  },
  {
    id: "G-27",
    name: "High downtown event parking buffer (+15m) flips Drive (12m -> 27m) behind Walk (19m)",
    category: "preferences",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 19, distanceMeters: 1520 }),
      liveEstimate({ mode: "transit", doorToDoorMinutes: 24, transferCount: 1 }),
      liveEstimate({ mode: "drive", doorToDoorMinutes: 27, parkingBufferMinutes: 15 }),
    ],
    expectedWinner: "walk",
    forbiddenWinners: ["drive", "transit"],
    expectedCloseCall: false,
  },
  {
    id: "G-28",
    name: "Lower comfortable walk threshold (15m) adds fatigue to 24m walk, favoring 23m direct TTC",
    category: "preferences",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 24, distanceMeters: 1920 }),
      liveEstimate({ mode: "transit", doorToDoorMinutes: 23, transferCount: 0 }),
      liveEstimate({ mode: "drive", doorToDoorMinutes: 30, parkingBufferMinutes: 8 }),
    ],
    options: { maxComfortableWalkMinutes: 15 },
    expectedWinner: "transit",
    forbiddenWinners: ["drive"],
    expectedCloseCall: true,
  },

  // --- Category 7: Trustworthiness, Data Basis & Uncertainty Calibration ---
  {
    id: "G-29",
    name: "Simulated demo fixture data never claims clear confidence and discloses sample basis",
    category: "trustworthiness",
    estimates: [
      liveEstimate({
        mode: "walk",
        doorToDoorMinutes: 16,
        freshness: {
          status: "live",
          source: "demo_fixture",
          observedAt: NOW,
          ageSec: 0,
          degradedReason: "DEMO_MODE",
        },
      }),
      liveEstimate({
        mode: "transit",
        doorToDoorMinutes: 28,
        bunched: true,
        freshness: {
          status: "live",
          source: "demo_fixture",
          observedAt: NOW,
          ageSec: 0,
          degradedReason: "DEMO_MODE",
        },
      }),
      liveEstimate({
        mode: "drive",
        doorToDoorMinutes: 25,
        parkingBufferMinutes: 5,
        freshness: {
          status: "live",
          source: "demo_fixture",
          observedAt: NOW,
          ageSec: 0,
          degradedReason: "DEMO_MODE",
        },
      }),
    ],
    expectedWinner: "walk",
    forbiddenWinners: ["transit", "drive"],
    expectedConfidence: "degraded",
    expectedDataBasis: "simulated",
    minLimitationsCount: 1,
  },
  {
    id: "G-30",
    name: "Overlapping uncertainty ranges downgrade confidence from clear to close_call even when raw margin > 3m",
    category: "trustworthiness",
    estimates: [
      liveEstimate({
        mode: "walk",
        doorToDoorMinutes: 24,
        minMinutes: 20,
        maxMinutes: 28,
      }),
      liveEstimate({
        mode: "transit",
        doorToDoorMinutes: 20,
        transferCount: 0,
        minMinutes: 17,
        maxMinutes: 23,
      }),
      liveEstimate({
        mode: "drive",
        doorToDoorMinutes: 34,
        parkingBufferMinutes: 5,
      }),
    ],
    expectedWinner: "transit",
    forbiddenWinners: ["drive"],
    expectedCloseCall: false,
    expectedConfidence: "close_call",
    expectedDataBasis: "live",
    minLimitationsCount: 1,
  },
  {
    id: "G-31",
    name: "Line 5 Eglinton scheduled-only subway winner never claims clear confidence and explains schedule basis",
    category: "trustworthiness",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 65, distanceMeters: 5200 }),
      liveEstimate({
        mode: "transit",
        doorToDoorMinutes: 18,
        transferCount: 0,
        freshness: {
          status: "scheduled",
          source: "google_routes",
          observedAt: NOW,
          ageSec: 0,
          degradedReason: "SUBWAY_NO_LIVE",
        },
      }),
      liveEstimate({ mode: "drive", doorToDoorMinutes: 32, parkingBufferMinutes: 5 }),
    ],
    expectedWinner: "transit",
    forbiddenWinners: ["walk", "drive"],
    expectedConfidence: "degraded",
    expectedDegradedData: true,
    expectedDataBasis: "mixed",
    minLimitationsCount: 1,
  },
  {
    id: "G-32",
    name: "Degraded TTC alerts feed forces non-clear confidence and includes alert limitation note",
    category: "trustworthiness",
    estimates: [
      liveEstimate({ mode: "walk", doorToDoorMinutes: 38, distanceMeters: 3000 }),
      liveEstimate({ mode: "transit", doorToDoorMinutes: 14, transferCount: 0 }),
      liveEstimate({ mode: "drive", doorToDoorMinutes: 25, parkingBufferMinutes: 5 }),
    ],
    alertJudgment: { status: "feed_degraded" },
    expectedWinner: "transit",
    forbiddenWinners: ["walk"],
    expectedConfidence: "degraded",
    expectedDegradedData: true,
    expectedDataBasis: "mixed",
    minLimitationsCount: 1,
  },
];
