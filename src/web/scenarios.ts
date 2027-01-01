import type { FeedFreshness, PlaceRef, TravelMode } from "../shared/types.ts";

export interface QuickScenario {
  id: string;
  testId: string;
  label: string;
  origin: PlaceRef;
  destination: PlaceRef;
}

/**
 * Five curated Greater Toronto Area example routes aligned with backend demo fixtures
 * so commuters (and E2E tests) can test realistic walk/transit/drive scenarios in one tap.
 */
export const QUICK_SCENARIOS: readonly QuickScenario[] = [
  {
    id: "ttc-short",
    testId: "quick-scenario-ttc-short",
    label: "Union → Eaton Centre",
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
    label: "King & Spadina → Yonge-Dundas",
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
    label: "Union → Square One",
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
  {
    id: "viva-corridor",
    testId: "quick-scenario-viva-corridor",
    label: "Finch → Vaughan MC",
    origin: {
      label: "Finch Station, North York",
      placeId: "demo-finch-station",
      coords: { lat: 43.7805, lng: -79.415 },
    },
    destination: {
      label: "Vaughan Metropolitan Centre",
      placeId: "demo-vaughan-metro",
      coords: { lat: 43.7942, lng: -79.5275 },
    },
  },
  {
    id: "ttc-degraded",
    testId: "quick-scenario-ttc-degraded",
    label: "St. George → Bloor-Yonge",
    origin: {
      label: "St. George Station, Toronto",
      placeId: "demo-st-george",
      coords: { lat: 43.6682, lng: -79.3997 },
    },
    destination: {
      label: "Bloor-Yonge Station, Toronto",
      placeId: "demo-bloor-yonge",
      coords: { lat: 43.6709, lng: -79.3858 },
    },
  },
];

export const MODE_LABELS: Record<TravelMode, string> = {
  walk: "Walk",
  transit: "Public transit",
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
  return `Arrives ${target.toLocaleTimeString("en-CA", { timeZone: "America/Toronto", hour: "numeric", minute: "2-digit", timeZoneName: "short" })}`;
}

export function formatFreshnessBadge(freshness: FeedFreshness): {
  label: string;
  tone: "live" | "warn" | "neutral" | "error";
} {
  if (freshness.status === "unavailable") {
    return { label: "Unavailable", tone: "error" };
  }
  if (freshness.status === "stale") {
    return { label: "Stale", tone: "warn" };
  }
  if (freshness.status === "scheduled") {
    return { label: "Schedule only", tone: "warn" };
  }
  if (freshness.source === "demo_fixture" || freshness.degradedReason === "DEMO_MODE") {
    return { label: "Simulated", tone: "neutral" };
  }
  if (freshness.status === "estimated") {
    return { label: "Estimated", tone: "warn" };
  }
  return {
    label: freshness.ageSec > 90 ? `Live · ${Math.round(freshness.ageSec / 60)}m old` : "Live",
    tone: "live",
  };
}
