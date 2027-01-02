import type {
  AttributionNotice,
  AutocompleteRequest,
  LatLng,
  ModeEstimate,
  PlaceRef,
  PlaceSuggestion,
  ProviderResult,
  ResolvePlaceRequest,
  TransitAgency,
  TravelMode,
  TripLeg,
} from "../../shared/types.ts";
import { redactSensitiveText } from "../env.ts";

export const GOOGLE_PLACES_AUTOCOMPLETE_URL =
  "https://places.googleapis.com/v1/places:autocomplete";
export const GOOGLE_PLACES_DETAILS_BASE_URL = "https://places.googleapis.com/v1/places";
export const GOOGLE_ROUTES_COMPUTE_URL =
  "https://routes.googleapis.com/directions/v2:computeRoutes";

/** Strictly Essentials fields only — never request displayName (triggers $17/1k Pro SKU). */
export const GOOGLE_PLACE_DETAILS_FIELD_MASK = "id,location,formattedAddress";

export const GOOGLE_AUTOCOMPLETE_FIELD_MASK = [
  "suggestions.placePrediction.placeId",
  "suggestions.placePrediction.text.text",
  "suggestions.placePrediction.structuredFormat.mainText.text",
  "suggestions.placePrediction.structuredFormat.secondaryText.text",
].join(",");

export const GOOGLE_WALK_FIELD_MASK = "routes.duration,routes.distanceMeters";
export const GOOGLE_DRIVE_FIELD_MASK =
  "routes.duration,routes.staticDuration,routes.distanceMeters";
export const GOOGLE_TRANSIT_FIELD_MASK = [
  "routes.duration",
  "routes.distanceMeters",
  "routes.legs.steps.transitDetails",
  "routes.legs.steps.staticDuration",
  "routes.legs.steps.travelMode",
].join(",");

export const GOOGLE_REQUEST_TIMEOUT_MS = 2_800;

const TORONTO_CENTER: LatLng = { lat: 43.6532, lng: -79.3832 };
const GTA_BIAS_RADIUS_METERS = 50_000;

export const GOOGLE_MAPS_ATTRIBUTION: AttributionNotice = {
  provider: "Google Maps",
  text: "Routing and place search powered by Google Maps.",
  termsUrl: "https://cloud.google.com/maps-platform/terms",
  privacyUrl: "https://policies.google.com/privacy",
};

interface GoogleAutocompletePayload {
  suggestions?: Array<{
    placePrediction?: {
      placeId?: string;
      text?: { text?: string };
      structuredFormat?: {
        mainText?: { text?: string };
        secondaryText?: { text?: string };
      };
    };
  }>;
}

interface GooglePlaceDetailsPayload {
  id?: string;
  formattedAddress?: string;
  location?: {
    latitude?: number;
    longitude?: number;
  };
}

interface GoogleTransitStepDetails {
  stopDetails?: {
    departureStop?: { name?: string };
    arrivalStop?: { name?: string };
    departureTime?: string;
    arrivalTime?: string;
  };
  headsign?: string;
  transitLine?: {
    name?: string;
    nameShort?: string;
    agencies?: Array<{ name?: string }>;
    vehicle?: { type?: string };
  };
}

interface GoogleRouteStep {
  staticDuration?: string;
  travelMode?: string;
  transitDetails?: GoogleTransitStepDetails;
}

interface GoogleComputeRoutesPayload {
  routes?: Array<{
    duration?: string;
    staticDuration?: string;
    distanceMeters?: number;
    legs?: Array<{
      steps?: GoogleRouteStep[];
    }>;
  }>;
}

export function buildGoogleMapsDeepLink(
  origin: LatLng,
  destination: LatLng,
  mode: TravelMode,
): string {
  const modeParam: Record<TravelMode, string> = {
    walk: "walking",
    transit: "transit",
    drive: "driving",
  };
  const params = new URLSearchParams({
    api: "1",
    origin: `${origin.lat},${origin.lng}`,
    destination: `${destination.lat},${destination.lng}`,
    travelmode: modeParam[mode],
  });
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

export function parseGoogleDurationSeconds(duration: string | undefined): number | null {
  if (!duration) {
    return null;
  }
  const match = /^(\d+(?:\.\d+)?)s$/.exec(duration.trim());
  if (!match?.[1]) {
    return null;
  }
  const seconds = Number(match[1]);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

function secondsToWholeMinutes(seconds: number): number {
  return Math.max(1, Math.round(seconds / 60));
}

function detectTransitAgency(
  agencies: Array<{ name?: string }> | undefined,
  lineName: string | undefined,
  lineShortName: string | undefined,
): TransitAgency {
  const combined = [
    ...(agencies ?? []).map((agency) => agency.name ?? ""),
    lineName ?? "",
    lineShortName ?? "",
  ]
    .join(" ")
    .toLowerCase();

  if (combined.includes("up express") || combined.includes("upx")) {
    return "UPX";
  }
  if (combined.includes("go transit") || combined.includes("metrolinx")) {
    return "GO";
  }
  if (combined.includes("viva")) {
    return "VIVA";
  }
  if (combined.includes("york region") || /\byrt\b/.test(combined)) {
    return "YRT";
  }
  if (combined.includes("toronto transit") || /\bttc\b/.test(combined)) {
    return "TTC";
  }
  return "OTHER";
}

function mapHttpError<T>(status: number, apiKey: string, detail: string): ProviderResult<T> {
  const safeDetail = redactSensitiveText(detail, [apiKey]);
  if (status === 429) {
    return {
      ok: false,
      code: "RATE_LIMITED",
      retryable: true,
      provider: "google_routes",
      message: "Google Maps rate limit reached.",
    };
  }
  if (status === 404) {
    return {
      ok: false,
      code: "NO_SERVICE",
      retryable: false,
      provider: "google_routes",
      message: "Requested Google Maps resource was not found.",
    };
  }
  if (status >= 500) {
    return {
      ok: false,
      code: "UPSTREAM_ERROR",
      retryable: true,
      provider: "google_routes",
      message: `Google Maps upstream error (${status}): ${safeDetail}`,
    };
  }
  return {
    ok: false,
    code: "UPSTREAM_ERROR",
    retryable: false,
    provider: "google_routes",
    message: `Google Maps request rejected (${status}): ${safeDetail}`,
  };
}

function mapNetworkFailure<T>(error: unknown, apiKey: string): ProviderResult<T> {
  const isTimeout =
    error instanceof DOMException
      ? error.name === "TimeoutError" || error.name === "AbortError"
      : error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");

  if (isTimeout) {
    return {
      ok: false,
      code: "TIMEOUT",
      retryable: true,
      provider: "google_routes",
      message: "Google Maps request timed out.",
    };
  }

  const rawMessage = error instanceof Error ? error.message : "Network error calling Google Maps.";
  return {
    ok: false,
    code: "UPSTREAM_ERROR",
    retryable: true,
    provider: "google_routes",
    message: redactSensitiveText(rawMessage, [apiKey]),
  };
}

async function fetchJsonSafely<T>(
  url: string,
  init: RequestInit,
  apiKey: string,
  fetchImpl: typeof fetch,
): Promise<ProviderResult<T>> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.timeout(GOOGLE_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    return mapNetworkFailure(error, apiKey);
  }

  if (!response.ok) {
    let errorSnippet = "";
    try {
      errorSnippet = (await response.text()).slice(0, 200);
    } catch {
      errorSnippet = response.statusText;
    }
    return mapHttpError(response.status, apiKey, errorSnippet);
  }

  try {
    const payload = (await response.json()) as T;
    const nowIso = new Date().toISOString();
    return {
      ok: true,
      data: payload,
      freshness: {
        status: "live",
        source: "google_routes",
        observedAt: nowIso,
        ageSec: 0,
      },
    };
  } catch {
    return {
      ok: false,
      code: "INVALID_RESPONSE",
      retryable: false,
      provider: "google_routes",
      message: "Google Maps returned invalid JSON.",
    };
  }
}

export async function fetchGoogleAutocomplete(
  request: AutocompleteRequest,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ProviderResult<PlaceSuggestion[]>> {
  const center = request.biasCoords ?? TORONTO_CENTER;
  const body: Record<string, unknown> = {
    input: request.query,
    includedRegionCodes: ["ca"],
    locationBias: {
      circle: {
        center: { latitude: center.lat, longitude: center.lng },
        radius: GTA_BIAS_RADIUS_METERS,
      },
    },
  };
  if (request.sessionToken) {
    body.sessionToken = request.sessionToken;
  }

  const result = await fetchJsonSafely<GoogleAutocompletePayload>(
    GOOGLE_PLACES_AUTOCOMPLETE_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": GOOGLE_AUTOCOMPLETE_FIELD_MASK,
      },
      body: JSON.stringify(body),
    },
    apiKey,
    fetchImpl,
  );

  if (!result.ok) {
    return result;
  }

  const suggestions: PlaceSuggestion[] = [];
  for (const item of result.data.suggestions ?? []) {
    const prediction = item.placePrediction;
    const placeId = prediction?.placeId?.trim();
    if (!placeId) {
      continue;
    }
    const fullText = prediction?.text?.text?.trim() ?? "";
    const primaryText = prediction?.structuredFormat?.mainText?.text?.trim() || fullText;
    const secondaryText = prediction?.structuredFormat?.secondaryText?.text?.trim() ?? "";
    const label = fullText || (secondaryText ? `${primaryText}, ${secondaryText}` : primaryText);
    if (!label) {
      continue;
    }
    suggestions.push({
      placeId,
      primaryText,
      secondaryText,
      label,
    });
  }

  return {
    ok: true,
    data: suggestions,
    freshness: result.freshness,
  };
}

export async function fetchGooglePlaceDetails(
  request: ResolvePlaceRequest,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ProviderResult<PlaceRef>> {
  const url = new URL(`${GOOGLE_PLACES_DETAILS_BASE_URL}/${encodeURIComponent(request.placeId)}`);
  if (request.sessionToken) {
    url.searchParams.set("sessionToken", request.sessionToken);
  }

  const result = await fetchJsonSafely<GooglePlaceDetailsPayload>(
    url.toString(),
    {
      method: "GET",
      headers: {
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": GOOGLE_PLACE_DETAILS_FIELD_MASK,
      },
    },
    apiKey,
    fetchImpl,
  );

  if (!result.ok) {
    return result;
  }

  const lat = result.data.location?.latitude;
  const lng = result.data.location?.longitude;
  if (
    typeof lat !== "number" ||
    typeof lng !== "number" ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng)
  ) {
    return {
      ok: false,
      code: "INVALID_RESPONSE",
      retryable: false,
      provider: "google_routes",
      message: "Google Place Details response was missing valid coordinates.",
    };
  }

  const formattedAddress = result.data.formattedAddress?.trim();
  const label = request.label?.trim() || formattedAddress || request.placeId;

  return {
    ok: true,
    data: {
      placeId: result.data.id?.trim() || request.placeId,
      label,
      coords: { lat, lng },
      ...(formattedAddress ? { formattedAddress } : {}),
    },
    freshness: result.freshness,
  };
}

function toWaypoint(place: PlaceRef): Record<string, unknown> {
  // Coordinates are GTA-validated; a caller-supplied placeId is not bound to
  // them, so never let it redirect routing outside the service area.
  return {
    location: {
      latLng: {
        latitude: place.coords.lat,
        longitude: place.coords.lng,
      },
    },
  };
}

function parseTransitLegs(
  steps: readonly GoogleRouteStep[],
  departureIso: string,
): { legs: TripLeg[]; waitMinutes: number; transferCount: number } {
  const legs: TripLeg[] = [];
  let transitLegCount = 0;
  let pendingWalkSeconds = 0;
  let waitMinutes = 0;
  let sawTransitStep = false;
  // Time the commuter becomes free to walk to the next boarding: trip start, then each alighting.
  let cursorMs = Date.parse(departureIso);

  for (const step of steps) {
    const durationSec = parseGoogleDurationSeconds(step.staticDuration) ?? 0;

    if (step.transitDetails) {
      const details = step.transitDetails;
      const lineShortName = details.transitLine?.nameShort?.trim();
      const lineName = details.transitLine?.name?.trim();
      const agency = detectTransitAgency(details.transitLine?.agencies, lineName, lineShortName);
      const stopName = details.stopDetails?.departureStop?.name?.trim();
      const headsign = details.headsign?.trim();
      const departureMs = Date.parse(details.stopDetails?.departureTime ?? "");
      const arrivalMs = Date.parse(details.stopDetails?.arrivalTime ?? "");
      const accessWalkSeconds = pendingWalkSeconds;
      flushWalk(
        stopName
          ? `Walk to ${stopName}`
          : sawTransitStep
            ? "Walk to next stop"
            : "Walk to transit stop",
      );

      if (Number.isFinite(cursorMs) && Number.isFinite(departureMs)) {
        const waitSec = Math.max(
          0,
          Math.round((departureMs - cursorMs) / 1000) - accessWalkSeconds,
        );
        const legWaitMinutes = Math.round(waitSec / 60);
        if (!sawTransitStep) {
          waitMinutes = legWaitMinutes;
        }
        if (legWaitMinutes > 0) {
          legs.push({
            kind: "wait",
            durationMinutes: legWaitMinutes,
            label: stopName ? `Wait at ${stopName}` : "Wait for transit",
            agency,
            ...(lineShortName ? { lineShortName } : {}),
            ...(stopName ? { stopName } : {}),
          });
        }
      }
      sawTransitStep = true;
      cursorMs = arrivalMs;

      // The provider's step duration is not the scheduled ride; prefer the published times.
      const rideSeconds =
        Number.isFinite(departureMs) && Number.isFinite(arrivalMs) && arrivalMs > departureMs
          ? (arrivalMs - departureMs) / 1000
          : durationSec;

      transitLegCount += 1;
      const routeTitle = lineShortName || lineName || "Transit";
      const agencyPrefix = agency === "OTHER" ? "" : `${agency} `;
      legs.push({
        kind: "ride",
        durationMinutes: secondsToWholeMinutes(rideSeconds),
        label: `Ride ${agencyPrefix}${routeTitle}`,
        ...(details.stopDetails?.arrivalStop?.name
          ? { arrivalStop: details.stopDetails.arrivalStop.name }
          : {}),
        ...(details.stopDetails?.departureTime &&
        Number.isFinite(Date.parse(details.stopDetails.departureTime))
          ? { departureTime: details.stopDetails.departureTime }
          : {}),
        agency,
        ...(lineShortName ? { lineShortName } : {}),
        ...(lineName ? { lineName } : {}),
        ...(stopName ? { stopName } : {}),
        ...(headsign ? { headsign } : {}),
      });
      continue;
    }

    if (step.travelMode === "WALK" && durationSec > 0) {
      pendingWalkSeconds += durationSec;
    }
  }
  flushWalk("Walk to destination");

  return {
    legs,
    waitMinutes,
    transferCount: Math.max(0, transitLegCount - 1),
  };

  function flushWalk(label: string) {
    if (pendingWalkSeconds === 0) return;
    legs.push({ kind: "walk", durationMinutes: secondsToWholeMinutes(pendingWalkSeconds), label });
    pendingWalkSeconds = 0;
  }
}

export interface ComputeRouteParams {
  mode: TravelMode;
  origin: PlaceRef;
  destination: PlaceRef;
  departureTime?: string;
  parkingBufferMinutes?: number;
  trafficAware?: boolean;
  apiKey: string;
  fetchImpl?: typeof fetch;
  now?: Date;
}

export async function fetchGoogleRouteEstimate(
  params: ComputeRouteParams,
): Promise<ProviderResult<ModeEstimate>> {
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();
  const departureIso = params.departureTime ?? nowIso;
  const fetchImpl = params.fetchImpl ?? fetch;

  const googleMode: Record<TravelMode, string> = {
    walk: "WALK",
    transit: "TRANSIT",
    drive: "DRIVE",
  };

  const body: Record<string, unknown> = {
    origin: toWaypoint(params.origin),
    destination: toWaypoint(params.destination),
    travelMode: googleMode[params.mode],
  };

  let fieldMask = GOOGLE_WALK_FIELD_MASK;
  if (params.mode === "transit") {
    fieldMask = GOOGLE_TRANSIT_FIELD_MASK;
    body.departureTime = departureIso;
    body.computeAlternativeRoutes = true;
  } else if (params.mode === "drive") {
    fieldMask = GOOGLE_DRIVE_FIELD_MASK;
    body.routingPreference = params.trafficAware === false ? "TRAFFIC_UNAWARE" : "TRAFFIC_AWARE";
    if (params.trafficAware !== false && params.departureTime) {
      body.departureTime = departureIso;
    }
  }

  const result = await fetchJsonSafely<GoogleComputeRoutesPayload>(
    GOOGLE_ROUTES_COMPUTE_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": params.apiKey,
        "X-Goog-FieldMask": fieldMask,
      },
      body: JSON.stringify(body),
    },
    params.apiKey,
    fetchImpl,
  );

  if (!result.ok) {
    return result;
  }

  const primaryRoute = result.data.routes?.[0];
  if (!primaryRoute) {
    return {
      ok: false,
      code: "NO_SERVICE",
      retryable: false,
      provider: "google_routes",
      message: `No ${params.mode} route returned for this trip.`,
    };
  }

  const durationSec = parseGoogleDurationSeconds(primaryRoute.duration);
  if (durationSec === null) {
    return {
      ok: false,
      code: "INVALID_RESPONSE",
      retryable: false,
      provider: "google_routes",
      message: "Google Routes response did not include a valid duration.",
    };
  }

  const doorToDoorMinutes = secondsToWholeMinutes(durationSec);
  const distanceMeters =
    typeof primaryRoute.distanceMeters === "number" && Number.isFinite(primaryRoute.distanceMeters)
      ? Math.round(primaryRoute.distanceMeters)
      : null;
  const externalMapUrl = buildGoogleMapsDeepLink(
    params.origin.coords,
    params.destination.coords,
    params.mode,
  );

  if (params.mode === "walk") {
    const estimate: ModeEstimate = {
      mode: "walk",
      status: "available",
      doorToDoorMinutes,
      distanceMeters,
      freshness: {
        status: "live",
        source: "google_routes",
        observedAt: nowIso,
        ageSec: 0,
      },
      legs: [
        {
          kind: "walk",
          durationMinutes: doorToDoorMinutes,
          label: `Walk to ${params.destination.label}`,
        },
      ],
      externalMapUrl,
    };
    return { ok: true, data: estimate, freshness: estimate.freshness };
  }

  if (params.mode === "drive") {
    const staticSec = parseGoogleDurationSeconds(primaryRoute.staticDuration);
    const trafficDelayMinutes =
      params.trafficAware !== false && staticSec !== null
        ? Math.max(0, Math.round((durationSec - staticSec) / 60))
        : 0;
    const parkingBufferMinutes = params.parkingBufferMinutes ?? 5;
    const legs: TripLeg[] = [
      {
        kind: "drive",
        durationMinutes: doorToDoorMinutes,
        label:
          params.trafficAware === false
            ? `Drive to ${params.destination.label} (standard estimate)`
            : `Drive to ${params.destination.label}`,
      },
    ];
    if (parkingBufferMinutes > 0) {
      legs.push({
        kind: "park",
        durationMinutes: parkingBufferMinutes,
        label: "Allow time to park",
      });
    }

    const freshness =
      params.trafficAware === false
        ? {
            status: "estimated" as const,
            source: "google_routes" as const,
            observedAt: nowIso,
            ageSec: 0,
            degradedReason: "QUOTA_SHED_TRAFFIC" as const,
          }
        : {
            status: "live" as const,
            source: "google_routes" as const,
            observedAt: nowIso,
            ageSec: 0,
          };

    const estimate: ModeEstimate = {
      mode: "drive",
      status: "available",
      doorToDoorMinutes: doorToDoorMinutes + parkingBufferMinutes,
      distanceMeters,
      freshness,
      legs,
      trafficDelayMinutes,
      parkingBufferMinutes,
      externalMapUrl,
    };
    return { ok: true, data: estimate, freshness };
  }

  const steps = primaryRoute.legs?.flatMap((leg) => leg.steps ?? []) ?? [];
  const parsed = parseTransitLegs(steps, departureIso);
  // Provider durations can start at the first itinerary step, not the requested leave-at time.
  let finalArrival = Number.NaN;
  for (const step of steps) {
    if (step.transitDetails)
      finalArrival = Date.parse(step.transitDetails.stopDetails?.arrivalTime ?? "");
    else finalArrival += (parseGoogleDurationSeconds(step.staticDuration) ?? 0) * 1000;
  }
  const elapsed = (finalArrival - Date.parse(departureIso)) / 60_000;
  const legs =
    parsed.legs.length > 0
      ? parsed.legs
      : [
          {
            kind: "ride" as const,
            durationMinutes: doorToDoorMinutes,
            label: `Transit to ${params.destination.label}`,
          },
        ];

  const estimate: ModeEstimate = {
    mode: "transit",
    status: "available",
    doorToDoorMinutes: Math.max(
      doorToDoorMinutes,
      Number.isFinite(elapsed) ? Math.round(elapsed) : 0,
      legs.reduce((sum, leg) => sum + leg.durationMinutes, 0),
    ),
    distanceMeters,
    freshness: {
      status: "live",
      source: "google_routes",
      observedAt: nowIso,
      ageSec: 0,
    },
    legs,
    waitMinutes: parsed.waitMinutes,
    ...(steps.some((step) => step.transitDetails) ? { transferCount: parsed.transferCount } : {}),
    externalMapUrl,
  };
  return { ok: true, data: estimate, freshness: estimate.freshness };
}
