import type { FeedFreshness, PlaceRef, TravelMode } from "../shared/types.ts";

export interface QuickScenario {
  id: string;
  testId: string;
  label: string;
  origin: PlaceRef;
  destination: PlaceRef;
}

/**
 * Three concise Greater Toronto Area example routes shown only while idle.
 * Users and tests can still search any GTA location (e.g. St. George to Bloor-Yonge).
 */
export const QUICK_SCENARIOS: readonly QuickScenario[] = [
  {
    id: "ttc-short",
    testId: "quick-scenario-ttc-short",
    label: "TTC short wait",
    origin: {
      label: "Union Station, Toronto",
      placeId: "demo-union-station",
      coords: { lat: 43.6453, lng: -79.3806 },
    },
    destination: {
      label: "CF Toronto Eaton Centre",
      placeId: "demo-eaton-centre",
      coords: { lat: 43.6544, lng: -79.3807 },
    },
  },
  {
    id: "ttc-bunched",
    testId: "quick-scenario-ttc-bunched",
    label: "Bunched streetcar",
    origin: {
      label: "King & Spadina, Toronto",
      placeId: "demo-king-spadina",
      coords: { lat: 43.6457, lng: -79.395 },
    },
    destination: {
      label: "Yonge-Dundas Square, Toronto",
      placeId: "demo-yonge-dundas",
      coords: { lat: 43.6561, lng: -79.3802 },
    },
  },
  {
    id: "go-suburban",
    testId: "quick-scenario-go-suburban",
    label: "GO vs Drive",
    origin: {
      label: "Union Station, Toronto",
      placeId: "demo-union-station",
      coords: { lat: 43.6453, lng: -79.3806 },
    },
    destination: {
      label: "Square One, Mississauga",
      placeId: "demo-square-one",
      coords: { lat: 43.5933, lng: -79.6425 },
    },
  },
];

export const MODE_LABELS: Record<TravelMode, string> = {
  walk: "Walk",
  transit: "Transit",
  drive: "Drive",
};

export function formatMinutes(minutes: number): string {
  const rounded = Math.max(1, Math.round(minutes));
  if (rounded >= 60) {
    const hrs = Math.floor(rounded / 60);
    const rem = rounded % 60;
    return rem > 0 ? `${hrs} hr ${rem} min` : `${hrs} hr`;
  }
  return `${rounded} min`;
}

export function formatMinuteRange(
  minutes: number,
  minMinutes?: number,
  maxMinutes?: number,
): string {
  if (
    typeof minMinutes === "number" &&
    typeof maxMinutes === "number" &&
    Number.isFinite(minMinutes) &&
    Number.isFinite(maxMinutes)
  ) {
    const lo = Math.max(1, Math.round(minMinutes));
    const hi = Math.max(lo, Math.round(maxMinutes));
    if (hi > lo && hi < 60) {
      return `${lo}–${hi} min`;
    }
    if (hi > lo && hi >= 60) {
      const loHrs = Math.floor(lo / 60);
      const hiHrs = Math.floor(hi / 60);
      if (loHrs > 0 && loHrs === hiHrs) {
        return `${loHrs} hr ${lo % 60}–${hi % 60} min`;
      }
      return `${formatMinutes(lo)}–${formatMinutes(hi)}`;
    }
  }
  return formatMinutes(minutes);
}

export function formatDistance(meters: number | null): string | null {
  if (meters === null || !Number.isFinite(meters) || meters <= 0) {
    return null;
  }
  if (meters < 1000) {
    return `${Math.round(meters / 10) * 10} m`;
  }
  return `${(meters / 1000).toFixed(1)} km`;
}

export function formatArrivalClock(minutesFromNow: number, generatedAtIso?: string): string {
  const baseMs = generatedAtIso ? Date.parse(generatedAtIso) : Number.NaN;
  const startMs = Number.isFinite(baseMs) ? baseMs : Date.now();
  const target = new Date(startMs + Math.round(minutesFromNow) * 60_000);
  return `Arrives ${target.toLocaleTimeString("en-CA", {
    timeZone: "America/Toronto",
    hour: "numeric",
    minute: "2-digit",
  })}`;
}

export function getModeWarningBadge(freshness: FeedFreshness): {
  label: string;
  tone: "warn" | "error";
} | null {
  if (freshness.status === "unavailable") {
    return { label: "Unavailable", tone: "error" };
  }
  if (freshness.status === "stale") {
    return { label: "Delayed feed", tone: "warn" };
  }
  if (freshness.status === "scheduled") {
    return { label: "Schedule only", tone: "warn" };
  }
  if (freshness.status === "estimated") {
    return { label: "Estimated", tone: "warn" };
  }
  return null;
}
