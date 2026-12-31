import { estimateFallbackWalkMinutes, haversineDistanceMeters } from "../../shared/decision.ts";
import type {
  LatLng,
  ModeEstimate,
  PlaceRef,
  PlaceSuggestion,
  TransitAlertSummary,
} from "../../shared/types.ts";
import { buildGoogleMapsDeepLink } from "./google-maps.ts";

export interface DemoLandmark extends PlaceSuggestion {
  coords: LatLng;
  formattedAddress: string;
  aliases: string[];
}

export const DEMO_LANDMARKS: readonly DemoLandmark[] = [
  {
    placeId: "demo-union-station",
    primaryText: "Union Station",
    secondaryText: "65 Front St W, Toronto, ON",
    label: "Union Station, Toronto",
    formattedAddress: "65 Front St W, Toronto, ON M5J 1E6",
    coords: { lat: 43.6453, lng: -79.3806 },
    aliases: ["union", "front st", "go train", "downtown"],
  },
  {
    placeId: "demo-eaton-centre",
    primaryText: "CF Toronto Eaton Centre",
    secondaryText: "220 Yonge St, Toronto, ON",
    label: "CF Toronto Eaton Centre",
    formattedAddress: "220 Yonge St, Toronto, ON M5B 2H1",
    coords: { lat: 43.6544, lng: -79.3807 },
    aliases: ["eaton", "eaton centre", "queen station", "dundas"],
  },
  {
    placeId: "demo-king-spadina",
    primaryText: "King & Spadina",
    secondaryText: "King St W & Spadina Ave, Toronto, ON",
    label: "King & Spadina, Toronto",
    formattedAddress: "King St W & Spadina Ave, Toronto, ON",
    coords: { lat: 43.6457, lng: -79.395 },
    aliases: ["king spadina", "504", "fashion district", "spadina"],
  },
  {
    placeId: "demo-yonge-dundas",
    primaryText: "Yonge-Dundas Square",
    secondaryText: "1 Dundas St E, Toronto, ON",
    label: "Yonge-Dundas Square, Toronto",
    formattedAddress: "1 Dundas St E, Toronto, ON M5B 2R8",
    coords: { lat: 43.6561, lng: -79.3802 },
    aliases: ["yonge dundas", "sankofa square", "dundas square"],
  },
  {
    placeId: "demo-square-one",
    primaryText: "Square One Shopping Centre",
    secondaryText: "100 City Centre Dr, Mississauga, ON",
    label: "Square One, Mississauga",
    formattedAddress: "100 City Centre Dr, Mississauga, ON L5B 2C9",
    coords: { lat: 43.5933, lng: -79.6425 },
    aliases: ["square one", "mississauga", "city centre"],
  },
  {
    placeId: "demo-finch-station",
    primaryText: "Finch Station",
    secondaryText: "5697 Yonge St, North York, ON",
    label: "Finch Station, North York",
    formattedAddress: "5697 Yonge St, North York, ON M2M 3S9",
    coords: { lat: 43.7805, lng: -79.415 },
    aliases: ["finch", "north york", "yonge finch", "viva blue"],
  },
  {
    placeId: "demo-vaughan-metro",
    primaryText: "Vaughan Metropolitan Centre",
    secondaryText: "3150 Hwy 7, Vaughan, ON",
    label: "Vaughan Metropolitan Centre",
    formattedAddress: "3150 Hwy 7, Vaughan, ON L4K 0A8",
    coords: { lat: 43.7942, lng: -79.5275 },
    aliases: ["vmc", "vaughan", "viva orange", "highway 7", "yrt"],
  },
  {
    placeId: "demo-st-george",
    primaryText: "St. George Station",
    secondaryText: "113 St George St, Toronto, ON",
    label: "St. George Station, Toronto",
    formattedAddress: "113 St George St, Toronto, ON M5S 2E8",
    coords: { lat: 43.6682, lng: -79.3997 },
    aliases: ["st george", "saint george", "uoft", "line 2"],
  },
  {
    placeId: "demo-bloor-yonge",
    primaryText: "Bloor-Yonge Station",
    secondaryText: "20 Bloor St E, Toronto, ON",
    label: "Bloor-Yonge Station, Toronto",
    formattedAddress: "20 Bloor St E, Toronto, ON M4W 3G7",
    coords: { lat: 43.6709, lng: -79.3858 },
    aliases: ["bloor yonge", "yorkville", "bloor"],
  },
  {
    placeId: "demo-yorkdale",
    primaryText: "Yorkdale Shopping Centre",
    secondaryText: "3401 Dufferin St, North York, ON",
    label: "Yorkdale Shopping Centre",
    formattedAddress: "3401 Dufferin St, North York, ON M6A 2T9",
    coords: { lat: 43.7254, lng: -79.4521 },
    aliases: ["yorkdale", "dufferin", "401"],
  },
];

export interface DemoCompareBundle {
  estimates: ModeEstimate[];
  alerts: TransitAlertSummary[];
  degradedNotices: string[];
}

export function searchDemoPlaces(query: string): PlaceSuggestion[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) {
    return [];
  }

  return DEMO_LANDMARKS.filter((landmark) => {
    const haystack = [
      landmark.primaryText,
      landmark.secondaryText,
      landmark.label,
      ...landmark.aliases,
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(normalized);
  })
    .slice(0, 6)
    .map(({ placeId, primaryText, secondaryText, label, coords }) => ({
      placeId,
      primaryText,
      secondaryText,
      label,
      coords,
    }));
}

export function resolveDemoPlace(placeId: string): PlaceRef | null {
  const match = DEMO_LANDMARKS.find((landmark) => landmark.placeId === placeId);
  if (!match) {
    return null;
  }
  return {
    placeId: match.placeId,
    label: match.label,
    coords: match.coords,
    formattedAddress: match.formattedAddress,
  };
}

function matchesLandmark(place: PlaceRef, landmarkId: string): boolean {
  if (place.placeId === landmarkId) {
    return true;
  }
  const landmark = DEMO_LANDMARKS.find((item) => item.placeId === landmarkId);
  if (!landmark) {
    return false;
  }
  return haversineDistanceMeters(place.coords, landmark.coords) <= 350;
}

function demoFreshness(nowIso: string, ageSec = 15) {
  return {
    status: "live" as const,
    source: "demo_fixture" as const,
    observedAt: nowIso,
    ageSec,
    degradedReason: "DEMO_MODE" as const,
  };
}

/**
 * Generates deterministic, explicitly simulated GTA commute estimates for Demo Mode.
 */
export function buildDemoCompareBundle(params: {
  origin: PlaceRef;
  destination: PlaceRef;
  includeDrive: boolean;
  parkingBufferMinutes?: number;
  now?: Date;
}): DemoCompareBundle {
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();
  const parkingBuffer = params.parkingBufferMinutes ?? 5;
  const { origin, destination, includeDrive } = params;

  const walkUrl = buildGoogleMapsDeepLink(origin.coords, destination.coords, "walk");
  const transitUrl = buildGoogleMapsDeepLink(origin.coords, destination.coords, "transit");
  const driveUrl = buildGoogleMapsDeepLink(origin.coords, destination.coords, "drive");

  // 1. Union Station -> CF Toronto Eaton Centre (short TTC wait vs walk)
  if (
    matchesLandmark(origin, "demo-union-station") &&
    matchesLandmark(destination, "demo-eaton-centre")
  ) {
    const estimates: ModeEstimate[] = [
      {
        mode: "walk",
        status: "available",
        doorToDoorMinutes: 15,
        distanceMeters: 1_200,
        freshness: demoFreshness(nowIso, 10),
        legs: [{ kind: "walk", durationMinutes: 15, label: "Walk north on Yonge St" }],
        externalMapUrl: walkUrl,
      },
      {
        mode: "transit",
        status: "available",
        doorToDoorMinutes: 10,
        distanceMeters: 1_150,
        freshness: demoFreshness(nowIso, 12),
        waitMinutes: 2,
        transferCount: 0,
        legs: [
          { kind: "walk", durationMinutes: 2, label: "Walk to Union Subway Station" },
          {
            kind: "wait",
            durationMinutes: 2,
            label: "Wait for northbound Line 1 train",
            agency: "TTC",
            lineShortName: "1",
            stopName: "Union Station",
          },
          {
            kind: "ride",
            durationMinutes: 4,
            label: "Ride TTC Line 1 to Queen Station",
            agency: "TTC",
            lineShortName: "1",
            lineName: "Line 1 Yonge-University",
            headsign: "Finch",
          },
          { kind: "walk", durationMinutes: 2, label: "Walk into CF Toronto Eaton Centre" },
        ],
        externalMapUrl: transitUrl,
      },
    ];
    if (includeDrive) {
      estimates.push({
        mode: "drive",
        status: "available",
        doorToDoorMinutes: 14 + parkingBuffer,
        distanceMeters: 1_450,
        freshness: demoFreshness(nowIso, 10),
        trafficDelayMinutes: 5,
        parkingBufferMinutes: parkingBuffer,
        legs: [
          { kind: "drive", durationMinutes: 14, label: "Drive via Bay St & Queen St W" },
          ...(parkingBuffer > 0
            ? [
                {
                  kind: "park" as const,
                  durationMinutes: parkingBuffer,
                  label: "Allow time to park",
                },
              ]
            : []),
        ],
        externalMapUrl: driveUrl,
      });
    }
    return { estimates, alerts: [], degradedNotices: [] };
  }

  // 2. King & Spadina -> Yonge-Dundas Square (bunched 504 streetcar -> Walk wins)
  if (
    matchesLandmark(origin, "demo-king-spadina") &&
    matchesLandmark(destination, "demo-yonge-dundas")
  ) {
    const estimates: ModeEstimate[] = [
      {
        mode: "walk",
        status: "available",
        doorToDoorMinutes: 17,
        distanceMeters: 1_380,
        freshness: demoFreshness(nowIso, 8),
        legs: [{ kind: "walk", durationMinutes: 17, label: "Walk east along Queen St W" }],
        externalMapUrl: walkUrl,
      },
      {
        mode: "transit",
        status: "available",
        doorToDoorMinutes: 20,
        distanceMeters: 1_650,
        freshness: demoFreshness(nowIso, 18),
        waitMinutes: 11,
        transferCount: 0,
        bunched: true,
        legs: [
          { kind: "walk", durationMinutes: 2, label: "Walk to King St W at Spadina Ave" },
          {
            kind: "wait",
            durationMinutes: 11,
            label: "Wait for bunched 504 King streetcar",
            agency: "TTC",
            lineShortName: "504",
            stopName: "King St W at Spadina Ave",
          },
          {
            kind: "ride",
            durationMinutes: 5,
            label: "Ride TTC 504 King eastbound to Yonge St",
            agency: "TTC",
            lineShortName: "504",
            lineName: "504 King",
            headsign: "Broadview Station",
          },
          { kind: "walk", durationMinutes: 2, label: "Walk north to Yonge-Dundas Square" },
        ],
        externalMapUrl: transitUrl,
      },
    ];
    if (includeDrive) {
      estimates.push({
        mode: "drive",
        status: "available",
        doorToDoorMinutes: 18 + parkingBuffer,
        distanceMeters: 2_100,
        freshness: demoFreshness(nowIso, 10),
        trafficDelayMinutes: 7,
        parkingBufferMinutes: parkingBuffer,
        legs: [
          { kind: "drive", durationMinutes: 18, label: "Drive via Richmond St W & Victoria St" },
          ...(parkingBuffer > 0
            ? [
                {
                  kind: "park" as const,
                  durationMinutes: parkingBuffer,
                  label: "Allow time to park",
                },
              ]
            : []),
        ],
        externalMapUrl: driveUrl,
      });
    }
    return { estimates, alerts: [], degradedNotices: [] };
  }

  // 3. Union Station -> Square One Mississauga (GO Transit vs Drive)
  if (
    matchesLandmark(origin, "demo-union-station") &&
    matchesLandmark(destination, "demo-square-one")
  ) {
    const estimates: ModeEstimate[] = [
      {
        mode: "walk",
        status: "available",
        doorToDoorMinutes: 295,
        distanceMeters: 23_600,
        freshness: demoFreshness(nowIso, 10),
        legs: [{ kind: "walk", durationMinutes: 295, label: "Walk to Square One, Mississauga" }],
        externalMapUrl: walkUrl,
      },
      {
        mode: "transit",
        status: "available",
        doorToDoorMinutes: 38,
        distanceMeters: 26_400,
        freshness: demoFreshness(nowIso, 22),
        waitMinutes: 6,
        transferCount: 0,
        legs: [
          { kind: "walk", durationMinutes: 4, label: "Walk to Union Station Bus Terminal" },
          {
            kind: "wait",
            durationMinutes: 6,
            label: "Wait for GO Route 21 express bus",
            agency: "GO",
            lineShortName: "21",
            stopName: "Union Station Bus Terminal",
          },
          {
            kind: "ride",
            durationMinutes: 24,
            label: "Ride GO Transit 21 Express to Square One",
            agency: "GO",
            lineShortName: "21",
            lineName: "Milton GO Bus",
            headsign: "Square One GO",
          },
          { kind: "walk", durationMinutes: 4, label: "Walk to Square One Shopping Centre" },
        ],
        externalMapUrl: transitUrl,
      },
    ];
    if (includeDrive) {
      estimates.push({
        mode: "drive",
        status: "available",
        doorToDoorMinutes: 42 + parkingBuffer,
        distanceMeters: 27_800,
        freshness: demoFreshness(nowIso, 12),
        trafficDelayMinutes: 12,
        parkingBufferMinutes: parkingBuffer,
        legs: [
          { kind: "drive", durationMinutes: 42, label: "Drive via Gardiner Expy W & QEW" },
          ...(parkingBuffer > 0
            ? [
                {
                  kind: "park" as const,
                  durationMinutes: parkingBuffer,
                  label: "Allow time to park",
                },
              ]
            : []),
        ],
        externalMapUrl: driveUrl,
      });
    }
    return { estimates, alerts: [], degradedNotices: [] };
  }

  // 4. Finch Station -> Vaughan Metropolitan Centre (VIVA/YRT vs Drive)
  if (
    matchesLandmark(origin, "demo-finch-station") &&
    matchesLandmark(destination, "demo-vaughan-metro")
  ) {
    const estimates: ModeEstimate[] = [
      {
        mode: "walk",
        status: "available",
        doorToDoorMinutes: 132,
        distanceMeters: 10_600,
        freshness: demoFreshness(nowIso, 10),
        legs: [{ kind: "walk", durationMinutes: 132, label: "Walk west along Steeles Ave W" }],
        externalMapUrl: walkUrl,
      },
      {
        mode: "transit",
        status: "available",
        doorToDoorMinutes: 33,
        distanceMeters: 12_900,
        freshness: demoFreshness(nowIso, 20),
        waitMinutes: 6,
        transferCount: 1,
        legs: [
          { kind: "walk", durationMinutes: 3, label: "Walk to Finch GO Bus Terminal" },
          {
            kind: "wait",
            durationMinutes: 6,
            label: "Wait for Viva Blue northbound",
            agency: "VIVA",
            lineShortName: "601",
            stopName: "Finch Terminal",
          },
          {
            kind: "ride",
            durationMinutes: 10,
            label: "Ride Viva Blue to Richmond Hill Centre",
            agency: "VIVA",
            lineShortName: "601",
            lineName: "Viva Blue",
            headsign: "Newmarket",
          },
          {
            kind: "ride",
            durationMinutes: 11,
            label: "Ride Viva Orange westbound along Hwy 7 rapidway",
            agency: "VIVA",
            lineShortName: "605",
            lineName: "Viva Orange",
            headsign: "Vaughan Metropolitan Centre",
          },
          { kind: "walk", durationMinutes: 3, label: "Walk to Vaughan Metropolitan Centre" },
        ],
        externalMapUrl: transitUrl,
      },
    ];
    if (includeDrive) {
      estimates.push({
        mode: "drive",
        status: "available",
        doorToDoorMinutes: 22 + parkingBuffer,
        distanceMeters: 12_400,
        freshness: demoFreshness(nowIso, 12),
        trafficDelayMinutes: 4,
        parkingBufferMinutes: parkingBuffer,
        legs: [
          { kind: "drive", durationMinutes: 22, label: "Drive via Steeles Ave W & Hwy 7" },
          ...(parkingBuffer > 0
            ? [
                {
                  kind: "park" as const,
                  durationMinutes: parkingBuffer,
                  label: "Allow time to park",
                },
              ]
            : []),
        ],
        externalMapUrl: driveUrl,
      });
    }
    return { estimates, alerts: [], degradedNotices: [] };
  }

  // 5. St. George Station -> Bloor-Yonge Station (degraded TTC Line 2 scheduled-only + active subway alert)
  if (
    matchesLandmark(origin, "demo-st-george") &&
    matchesLandmark(destination, "demo-bloor-yonge")
  ) {
    const line2Alert: TransitAlertSummary = {
      id: "demo-ttc-line2-signal-delay",
      agency: "TTC",
      severity: "major",
      headline: "Line 2 Bloor-Danforth: Delays eastbound near Bloor-Yonge due to signal repairs.",
      affectedRoutes: ["2"],
      observedAt: nowIso,
    };
    const estimates: ModeEstimate[] = [
      {
        mode: "walk",
        status: "available",
        doorToDoorMinutes: 16,
        distanceMeters: 1_250,
        freshness: demoFreshness(nowIso, 10),
        legs: [{ kind: "walk", durationMinutes: 16, label: "Walk east along Bloor St W" }],
        externalMapUrl: walkUrl,
      },
      {
        mode: "transit",
        status: "available",
        doorToDoorMinutes: 11,
        distanceMeters: 1_180,
        freshness: {
          status: "scheduled",
          source: "demo_fixture",
          observedAt: nowIso,
          ageSec: 0,
          degradedReason: "SUBWAY_NO_LIVE",
        },
        waitMinutes: 4,
        transferCount: 0,
        activeAlerts: [line2Alert],
        legs: [
          { kind: "walk", durationMinutes: 3, label: "Walk to St. George Station platform" },
          {
            kind: "wait",
            durationMinutes: 4,
            label: "Scheduled wait for eastbound Line 2 train",
            agency: "TTC",
            lineShortName: "2",
            stopName: "St. George Station",
          },
          {
            kind: "ride",
            durationMinutes: 2,
            label: "Ride TTC Line 2 eastbound to Bloor-Yonge",
            agency: "TTC",
            lineShortName: "2",
            lineName: "Line 2 Bloor-Danforth",
            headsign: "Kennedy",
          },
          { kind: "walk", durationMinutes: 2, label: "Walk to Bloor-Yonge exit" },
        ],
        externalMapUrl: transitUrl,
      },
    ];
    if (includeDrive) {
      estimates.push({
        mode: "drive",
        status: "available",
        doorToDoorMinutes: 13 + parkingBuffer,
        distanceMeters: 1_400,
        freshness: demoFreshness(nowIso, 10),
        trafficDelayMinutes: 5,
        parkingBufferMinutes: parkingBuffer,
        legs: [
          { kind: "drive", durationMinutes: 13, label: "Drive east on Bloor St W" },
          ...(parkingBuffer > 0
            ? [
                {
                  kind: "park" as const,
                  durationMinutes: parkingBuffer,
                  label: "Allow time to park",
                },
              ]
            : []),
        ],
        externalMapUrl: driveUrl,
      });
    }
    return {
      estimates,
      alerts: [line2Alert],
      degradedNotices: [
        "Live TTC Line 2 train tracking is temporarily unavailable — showing scheduled times alongside an active subway alert.",
      ],
    };
  }

  // Deterministic Haversine-based fallback for any arbitrary GTA origin/destination pair
  const walkFallback = estimateFallbackWalkMinutes(origin.coords, destination.coords);
  const roadDistanceMeters = Math.max(300, Math.round(walkFallback.distanceMeters * 1.1));
  const transitRideMinutes = Math.max(3, Math.round(roadDistanceMeters / 370)); // ~22 km/h urban avg
  const transitWaitMinutes = 6;
  const transitAccessMinutes = 4;
  const transitTotalMinutes = transitRideMinutes + transitWaitMinutes + transitAccessMinutes;
  const driveMinutes = Math.max(4, Math.round(roadDistanceMeters / 540) + 3); // ~32 km/h urban + traffic

  const estimates: ModeEstimate[] = [
    {
      mode: "walk",
      status: "available",
      doorToDoorMinutes: walkFallback.minutes,
      distanceMeters: walkFallback.distanceMeters,
      freshness: demoFreshness(nowIso, 10),
      legs: [
        {
          kind: "walk",
          durationMinutes: walkFallback.minutes,
          label: `Walk to ${destination.label}`,
        },
      ],
      externalMapUrl: walkUrl,
    },
    {
      mode: "transit",
      status: "available",
      doorToDoorMinutes: transitTotalMinutes,
      distanceMeters: roadDistanceMeters,
      freshness: demoFreshness(nowIso, 15),
      waitMinutes: transitWaitMinutes,
      transferCount: roadDistanceMeters > 8_000 ? 1 : 0,
      legs: [
        { kind: "walk", durationMinutes: 2, label: "Walk to nearby transit stop" },
        {
          kind: "wait",
          durationMinutes: transitWaitMinutes,
          label: "Wait for next vehicle",
          agency: "TTC",
        },
        {
          kind: "ride",
          durationMinutes: transitRideMinutes,
          label: `Ride GTA transit toward ${destination.label}`,
          agency: "TTC",
        },
        { kind: "walk", durationMinutes: 2, label: `Walk to ${destination.label}` },
      ],
      externalMapUrl: transitUrl,
    },
  ];

  if (includeDrive) {
    estimates.push({
      mode: "drive",
      status: "available",
      doorToDoorMinutes: driveMinutes + parkingBuffer,
      distanceMeters: roadDistanceMeters,
      freshness: demoFreshness(nowIso, 10),
      trafficDelayMinutes: roadDistanceMeters > 5_000 ? 6 : 2,
      parkingBufferMinutes: parkingBuffer,
      legs: [
        { kind: "drive", durationMinutes: driveMinutes, label: `Drive to ${destination.label}` },
        ...(parkingBuffer > 0
          ? [{ kind: "park" as const, durationMinutes: parkingBuffer, label: "Allow time to park" }]
          : []),
      ],
      externalMapUrl: driveUrl,
    });
  }

  return { estimates, alerts: [], degradedNotices: [] };
}
