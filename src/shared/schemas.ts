import { z } from "zod";
import type { ApiError, LatLng } from "./types.ts";

/**
 * Generous Greater Toronto & Hamilton Area (GTHA) service bounding box.
 * Covers Hamilton/Burlington/Oakville west to Oshawa east and Lake Ontario north to Newmarket.
 */
export const GTA_BOUNDS = {
  minLat: 43.15,
  maxLat: 44.25,
  minLng: -80.1,
  maxLng: -78.65,
} as const;

export function isWithinGtaBounds(coords: LatLng): boolean {
  return (
    Number.isFinite(coords.lat) &&
    Number.isFinite(coords.lng) &&
    coords.lat >= GTA_BOUNDS.minLat &&
    coords.lat <= GTA_BOUNDS.maxLat &&
    coords.lng >= GTA_BOUNDS.minLng &&
    coords.lng <= GTA_BOUNDS.maxLng
  );
}

export const latLngSchema = z
  .object({
    lat: z
      .number()
      .finite()
      .min(-90, "Latitude is out of range.")
      .max(90, "Latitude is out of range."),
    lng: z
      .number()
      .finite()
      .min(-180, "Longitude is out of range.")
      .max(180, "Longitude is out of range."),
  })
  .refine(isWithinGtaBounds, {
    message: "Location must be within the Greater Toronto Area (GTA).",
  });

export const placeRefSchema = z.object({
  label: z
    .string()
    .trim()
    .min(1, "Location label is required.")
    .max(160, "Location label must be 160 characters or fewer."),
  coords: latLngSchema,
  placeId: z.string().trim().min(1).max(256).optional(),
  formattedAddress: z.string().trim().min(1).max(240).optional(),
});

export const comparePreferencesSchema = z
  .object({
    parkingBufferMinutes: z
      .number()
      .finite()
      .min(0, "Parking buffer cannot be negative.")
      .max(30, "Parking buffer cannot exceed 30 minutes.")
      .optional(),
    maxComfortableWalkMinutes: z
      .number()
      .finite()
      .min(5, "Comfortable walk threshold must be at least 5 minutes.")
      .max(90, "Comfortable walk threshold cannot exceed 90 minutes.")
      .optional(),
    includeDrive: z.boolean().optional(),
    transitCostCad: z.number().min(0).max(500).optional(),
    driveCostCad: z.number().min(0).max(500).optional(),
    minutesPerDollar: z.number().min(0).max(10).optional(),
    weatherWalkingWeight: z.number().min(0).max(1).optional(),
  })
  .refine(
    (p) =>
      !p.minutesPerDollar ||
      (p.transitCostCad !== undefined &&
        (p.includeDrive === false || p.driveCostCad !== undefined)),
    {
      message:
        "Enter a transit fare and, if driving is included, a driving cost before weighting prices.",
    },
  );

export const compareRequestSchema = z
  .object({
    origin: placeRefSchema,
    destination: placeRefSchema,
    departureTime: z.iso.datetime({ offset: true }).optional(),
    preferences: comparePreferencesSchema.optional(),
  })
  .refine(
    (req) =>
      Math.abs(req.origin.coords.lat - req.destination.coords.lat) > 0.0001 ||
      Math.abs(req.origin.coords.lng - req.destination.coords.lng) > 0.0001,
    {
      path: ["destination"],
      message: "Origin and destination must be different locations.",
    },
  )
  .refine(
    (req) => {
      if (!req.departureTime) return true;
      const delta = Date.parse(req.departureTime) - Date.now();
      return delta >= -3_600_000 && delta <= 7 * 24 * 3_600_000;
    },
    { path: ["departureTime"], message: "Departure time must be within the next 7 days." },
  );

export const autocompleteRequestSchema = z.object({
  query: z
    .string()
    .trim()
    .min(2, "Enter at least 2 characters to search.")
    .max(120, "Search query must be 120 characters or fewer."),
  sessionToken: z.string().trim().min(8).max(128).optional(),
  biasCoords: latLngSchema.optional(),
});

export const resolvePlaceRequestSchema = z.object({
  placeId: z
    .string()
    .trim()
    .min(2, "A valid place ID is required.")
    .max(256, "Place ID is too long."),
  sessionToken: z.string().trim().min(8).max(128).optional(),
  label: z.string().trim().min(1).max(160).optional(),
});

export function formatZodApiError(error: z.ZodError, requestId?: string): ApiError {
  const fieldErrors: Record<string, string[]> = {};
  let outOfArea = false;

  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? issue.path.join(".") : "_root";
    const existing = fieldErrors[key] ?? [];
    existing.push(issue.message);
    fieldErrors[key] = existing;

    if (issue.message.includes("Greater Toronto Area")) {
      outOfArea = true;
    }
  }

  const firstMessage = error.issues[0]?.message ?? "Request validation failed.";

  return {
    code: outOfArea ? "OUT_OF_SERVICE_AREA" : "VALIDATION_ERROR",
    message: firstMessage,
    retryable: false,
    ...(requestId ? { requestId } : {}),
    fieldErrors,
  };
}
