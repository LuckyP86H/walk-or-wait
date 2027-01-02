import type { PlaceRef } from "../shared/types.ts";

export interface RecentTrip {
  id: string;
  origin: PlaceRef;
  destination: PlaceRef;
  savedAt: string;
}

export const RECENT_TRIPS_STORAGE_KEY = "walk-or-wait-recent-trips";
export const MAX_RECENT_TRIPS = 3;

const CURRENT_LOCATION_LABELS = new Set(["current location", "my location"]);

/**
 * Privacy guard: never persist raw GPS coordinates or "Current location" entries.
 */
export function isPrivateCurrentLocation(place: PlaceRef): boolean {
  const normalized = place.label.trim().toLowerCase();
  if (CURRENT_LOCATION_LABELS.has(normalized)) {
    return true;
  }
  return normalized.startsWith("current location");
}

function isValidPlaceRef(value: unknown): value is PlaceRef {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.label !== "string" || candidate.label.trim().length === 0) {
    return false;
  }
  if (typeof candidate.coords !== "object" || candidate.coords === null) {
    return false;
  }
  const coords = candidate.coords as Record<string, unknown>;
  return (
    typeof coords.lat === "number" &&
    Number.isFinite(coords.lat) &&
    typeof coords.lng === "number" &&
    Number.isFinite(coords.lng)
  );
}

function isValidRecentTrip(value: unknown): value is RecentTrip {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.savedAt === "string" &&
    isValidPlaceRef(candidate.origin) &&
    isValidPlaceRef(candidate.destination) &&
    !isPrivateCurrentLocation(candidate.origin) &&
    !isPrivateCurrentLocation(candidate.destination)
  );
}

function buildTripKey(origin: PlaceRef, destination: PlaceRef): string {
  const originKey = (origin.placeId ?? origin.label).trim().toLowerCase();
  const destKey = (destination.placeId ?? destination.label).trim().toLowerCase();
  return `${originKey}::${destKey}`;
}

export function loadRecentTrips(): RecentTrip[] {
  if (typeof window === "undefined") {
    return [];
  }
  try {
    // PR#1 stored recents (possibly including GPS coords) and preferences
    // under legacy keys; delete them so private coords do not linger.
    window.localStorage.removeItem("walk-or-wait-recents");
    window.localStorage.removeItem("walk-or-wait-prefs");
    const raw = window.localStorage.getItem(RECENT_TRIPS_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(isValidRecentTrip).slice(0, MAX_RECENT_TRIPS);
  } catch {
    return [];
  }
}

export function saveRecentTrip(
  origin: PlaceRef,
  destination: PlaceRef,
  options?: { originIsGps?: boolean; destinationIsGps?: boolean },
): RecentTrip[] {
  const existing = loadRecentTrips();

  if (
    options?.originIsGps ||
    options?.destinationIsGps ||
    isPrivateCurrentLocation(origin) ||
    isPrivateCurrentLocation(destination)
  ) {
    return existing;
  }

  const id = buildTripKey(origin, destination);
  const entry: RecentTrip = {
    id,
    origin: {
      label: origin.label.trim(),
      coords: { lat: origin.coords.lat, lng: origin.coords.lng },
      ...(origin.placeId ? { placeId: origin.placeId } : {}),
    },
    destination: {
      label: destination.label.trim(),
      coords: { lat: destination.coords.lat, lng: destination.coords.lng },
      ...(destination.placeId ? { placeId: destination.placeId } : {}),
    },
    savedAt: new Date().toISOString(),
  };

  const next = [entry, ...existing.filter((item) => item.id !== id)].slice(0, MAX_RECENT_TRIPS);

  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(RECENT_TRIPS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota/private-mode errors; in-memory state still updates cleanly.
    }
  }

  return next;
}

export function clearRecentTrips(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.removeItem(RECENT_TRIPS_STORAGE_KEY);
  } catch {
    // Ignore restricted storage errors.
  }
}

export function shortenPlaceLabel(label: string): string {
  const withoutCity =
    label.replace(/,\s*(Toronto|Mississauga|North York|Vaughan|ON).*$/i, "").trim() || label;
  return withoutCity
    .replace(/\s+Shopping Centre$/i, "")
    .replace(/^CF Toronto\s+/i, "")
    .replace(/\s+Station$/i, "")
    .replace(/\s+Square$/i, "");
}

export function formatRecentTripLabel(trip: RecentTrip): string {
  return `${shortenPlaceLabel(trip.origin.label)} → ${shortenPlaceLabel(trip.destination.label)}`;
}
