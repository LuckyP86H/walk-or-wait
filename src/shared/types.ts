export type TravelMode = "walk" | "transit" | "drive";

export type FreshnessStatus = "live" | "stale" | "scheduled" | "estimated" | "unavailable";

export type DataSource =
  | "google_routes"
  | "ttc_gtfsrt"
  | "ttc_alerts"
  | "metrolinx_go"
  | "yrt_gtfsrt"
  | "haversine_fallback"
  | "demo_fixture";

export type DegradedReason =
  | "FEED_TIMEOUT"
  | "FEED_FLAP_LKG"
  | "SUBWAY_NO_LIVE"
  | "QUOTA_SHED_TRAFFIC"
  | "UPSTREAM_5XX"
  | "NO_SERVICE"
  | "DEMO_MODE";

export interface FeedFreshness {
  /** Freshness bucket: live (<=60s), stale (61-300s), scheduled, estimated, or unavailable. */
  status: FreshnessStatus;
  source: DataSource;
  /** ISO-8601 observation timestamp from the upstream feed header or provider response. */
  observedAt: string;
  /** Age in whole seconds relative to response generation time. */
  ageSec: number;
  degradedReason?: DegradedReason;
}

export type ProviderErrorCode =
  "TIMEOUT" | "RATE_LIMITED" | "UPSTREAM_ERROR" | "NO_SERVICE" | "INVALID_RESPONSE";

export type ProviderResult<T> =
  | {
      ok: true;
      data: T;
      freshness: FeedFreshness;
    }
  | {
      ok: false;
      code: ProviderErrorCode;
      retryable: boolean;
      provider: DataSource;
      message: string;
    };

export interface LatLng {
  lat: number;
  lng: number;
}

export interface PlaceRef {
  label: string;
  coords: LatLng;
  placeId?: string;
  formattedAddress?: string;
}

export interface PlaceSuggestion {
  placeId: string;
  primaryText: string;
  secondaryText: string;
  label: string;
  /** Present for curated/demo GTA landmarks without requiring a Place Details lookup. */
  coords?: LatLng;
}

export type TransitAgency = "TTC" | "GO" | "YRT" | "VIVA" | "UPX" | "OTHER";

export type TripLegKind = "walk" | "wait" | "ride" | "transfer" | "drive" | "park";

export interface TripLeg {
  kind: TripLegKind;
  durationMinutes: number;
  label: string;
  agency?: TransitAgency;
  lineShortName?: string;
  lineName?: string;
  stopName?: string;
  arrivalStop?: string;
  departureTime?: string;
  headsign?: string;
}

export type TransitAlertSeverity = "info" | "minor" | "major" | "severe";

export interface TransitAlertSummary {
  id: string;
  agency: Exclude<TransitAgency, "OTHER">;
  severity: TransitAlertSeverity;
  headline: string;
  affectedRoutes: string[];
  observedAt: string;
}

export type ModeAvailability = "available" | "unavailable";

export interface ModeEstimate {
  mode: TravelMode;
  status: ModeAvailability;
  /** Door-to-door trip duration in minutes when available; null when unavailable. */
  doorToDoorMinutes: number | null;
  /** Optional honest lower bound in minutes when travel time is uncertain. */
  minMinutes?: number;
  /** Optional honest upper bound in minutes when travel time is uncertain. */
  maxMinutes?: number;
  distanceMeters: number | null;
  freshness: FeedFreshness;
  legs: TripLeg[];
  /** Transit-specific reliability metadata. */
  waitMinutes?: number;
  transferCount?: number;
  bunched?: boolean;
  activeAlerts?: TransitAlertSummary[];
  /** Driving-specific traffic & parking metadata. */
  trafficDelayMinutes?: number;
  parkingBufferMinutes?: number;
  /** Plain-language explanation when status === "unavailable". */
  unavailableReason?: string;
  /** Optional external deep link (e.g. Google Maps directions URL). */
  externalMapUrl?: string;
}

export type ScorePenaltyCode =
  | "WALK_FATIGUE"
  | "TRANSIT_BUNCHING"
  | "TRANSIT_TRANSFER"
  | "TRANSIT_STALE_FEED"
  | "TRANSIT_SCHEDULED_ONLY"
  | "TRANSIT_ALERT_MAJOR"
  | "TRANSIT_ALERT_SEVERE"
  | "TRIP_COST"
  | "WEATHER_PREFERENCE"
  | "ESTIMATED_FALLBACK";

export interface ScorePenalty {
  code: ScorePenaltyCode;
  minutes: number;
  /** Plain-language commuter explanation (no math jargon). */
  reason: string;
}

export interface ModeScore {
  mode: TravelMode;
  available: boolean;
  rawMinutes: number | null;
  /** Deterministic lower bound in minutes when available (minMinutes <= rawMinutes). */
  minMinutes?: number;
  /** Deterministic upper bound in minutes when available (rawMinutes <= maxMinutes). */
  maxMinutes?: number;
  effectiveMinutes: number | null;
  penalties: ScorePenalty[];
  /** Short commuter-facing callouts for the mode card. */
  highlights: string[];
}

export type DecisionConfidence = "clear" | "close_call" | "degraded";

export type RecommendationDataBasis = "live" | "mixed" | "estimated" | "simulated";

export type AlertJudgment =
  | { status: "assessed"; probability: number }
  | { status: "off" | "no_alert" | "feed_degraded" | "unavailable" };

export interface CompareRecommendation {
  recommendedMode: TravelMode | null;
  runnerUpMode: TravelMode | null;
  confidence: DecisionConfidence;
  /** Explicit summary of what real or simulated data grounded this recommendation. */
  dataBasis: RecommendationDataBasis;
  /** 0–3 concise, plain-English statements of concrete limitations or assumptions. */
  limitations: string[];
  alertJudgment?: AlertJudgment;
  closeCall: boolean;
  degradedData: boolean;
  /** Scannable action headline in plain English. */
  headline: string;
  /** One crisp plain-language sentence with zero technical/math jargon. */
  rationale: string;
  /** Concrete trade-offs comparing the top options. */
  tradeOffs: string[];
  scores: ModeScore[];
}

export interface ComparePreferences {
  transitCostCad?: number;
  driveCostCad?: number;
  /** Minutes the commuter would spend to save one dollar. */
  minutesPerDollar?: number;
  /** Extra walking discomfort per outdoor walking minute (not added to arrival time). */
  weatherWalkingWeight?: number;
  /** Extra parking search buffer in minutes (defaults to 5). */
  parkingBufferMinutes?: number;
  /** Walk duration in minutes before a gentle fatigue buffer applies (defaults to 25). */
  maxComfortableWalkMinutes?: number;
  /** Whether to include driving in the comparison (defaults to true). */
  includeDrive?: boolean;
}

export interface CompareRequest {
  origin: PlaceRef;
  destination: PlaceRef;
  /** Optional ISO-8601 departure timestamp; defaults to now on the server. */
  departureTime?: string;
  preferences?: ComparePreferences;
}

export interface AttributionNotice {
  provider: "Google Maps" | "TTC Open Data" | "Metrolinx GO" | "YRT / VIVA";
  text: string;
  termsUrl?: string;
  privacyUrl?: string;
}

export interface LiveTtcStatus {
  alertsCount: number;
  subwayLiveLines: string[];
  freshness: FeedFreshness;
  note: string;
}

export interface CompareResponse {
  requestId: string;
  generatedAt: string;
  departureTime: string;
  demoMode: boolean;
  origin: PlaceRef;
  destination: PlaceRef;
  estimates: ModeEstimate[];
  recommendation: CompareRecommendation;
  alerts: TransitAlertSummary[];
  degradedNotices: string[];
  attributions: AttributionNotice[];
  /** Optional real keyless live TTC status, kept explicitly separate from routing estimates. */
  liveTtcStatus?: LiveTtcStatus;
}

export interface AutocompleteRequest {
  query: string;
  sessionToken?: string;
  biasCoords?: LatLng;
}

export interface AutocompleteResponse {
  suggestions: PlaceSuggestion[];
  demoMode: boolean;
}

export interface ResolvePlaceRequest {
  placeId: string;
  sessionToken?: string;
  label?: string;
}

export interface ResolvePlaceResponse {
  place: PlaceRef;
  demoMode: boolean;
}

export type ApiErrorCode =
  | "VALIDATION_ERROR"
  | "OUT_OF_SERVICE_AREA"
  | "RATE_LIMITED"
  | "UPSTREAMS_UNAVAILABLE"
  | "PLACE_NOT_FOUND"
  | "INTERNAL_ERROR";

export interface ApiError {
  code: ApiErrorCode;
  message: string;
  retryable: boolean;
  requestId?: string;
  retryAfterSec?: number;
  fieldErrors?: Record<string, string[]>;
}
