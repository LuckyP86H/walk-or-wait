/**
 * Sanitized recorded HTTP fixtures for Google Maps Platform (Routes API v2 + Places API New)
 * plus deterministic fault payloads (429 rate-limit, 500 upstream error, empty routes).
 *
 * Strictly synthetic/sanitized — contains ZERO live API keys or user coordinates.
 */

export const GTA_TEST_PLACES = {
  unionStation: {
    label: "Union Station, Toronto",
    coords: { lat: 43.6453, lng: -79.3806 },
    placeId: "ChIJ-test-union-station",
    formattedAddress: "65 Front St W, Toronto, ON M5J 1E6, Canada",
  },
  eatonCentre: {
    label: "CF Toronto Eaton Centre",
    coords: { lat: 43.6544, lng: -79.3807 },
    placeId: "ChIJ-test-eaton-centre",
    formattedAddress: "220 Yonge St, Toronto, ON M5B 2H1, Canada",
  },
  kingSpadina: {
    label: "King St W & Spadina Ave, Toronto",
    coords: { lat: 43.6454, lng: -79.3948 },
    placeId: "ChIJ-test-king-spadina",
    formattedAddress: "King St W & Spadina Ave, Toronto, ON, Canada",
  },
  yongeDundas: {
    label: "Yonge-Dundas Square, Toronto",
    coords: { lat: 43.6561, lng: -79.3802 },
    placeId: "ChIJ-test-yonge-dundas",
    formattedAddress: "1 Dundas St E, Toronto, ON M5B 2R8, Canada",
  },
  squareOne: {
    label: "Square One Shopping Centre, Mississauga",
    coords: { lat: 43.5933, lng: -79.6425 },
    placeId: "ChIJ-test-square-one",
    formattedAddress: "100 City Centre Dr, Mississauga, ON L5B 2C9, Canada",
  },
  finchStation: {
    label: "Finch Station, Toronto",
    coords: { lat: 43.7805, lng: -79.4158 },
    placeId: "ChIJ-test-finch-station",
    formattedAddress: "5697 Yonge St, North York, ON M2M 3T4, Canada",
  },
  vaughanMetro: {
    label: "Vaughan Metropolitan Centre",
    coords: { lat: 43.7942, lng: -79.5275 },
    placeId: "ChIJ-test-vaughan-metro",
    formattedAddress: "3150 Hwy 7, Vaughan, ON L4K 5N3, Canada",
  },
} as const;

/**
 * Places API (New): POST https://places.googleapis.com/v1/places:autocomplete
 */
export const GOOGLE_PLACES_AUTOCOMPLETE_FIXTURE = {
  suggestions: [
    {
      placePrediction: {
        placeId: "ChIJ-test-union-station",
        text: { text: "Union Station, Front Street West, Toronto, ON, Canada" },
        structuredFormat: {
          mainText: { text: "Union Station" },
          secondaryText: { text: "Front Street West, Toronto, ON, Canada" },
        },
      },
    },
    {
      placePrediction: {
        placeId: "ChIJ-test-union-bus",
        text: { text: "Union Station Bus Terminal, Bay Street, Toronto, ON, Canada" },
        structuredFormat: {
          mainText: { text: "Union Station Bus Terminal" },
          secondaryText: { text: "Bay Street, Toronto, ON, Canada" },
        },
      },
    },
  ],
} as const;

/**
 * Places API (New) Essentials: GET https://places.googleapis.com/v1/places/{placeId}
 * X-Goog-FieldMask: id,location,formattedAddress (NEVER displayName!)
 */
export const GOOGLE_PLACE_DETAILS_ESSENTIALS_FIXTURE = {
  id: "ChIJ-test-union-station",
  formattedAddress: "65 Front St W, Toronto, ON M5J 1E6, Canada",
  location: {
    latitude: 43.6453,
    longitude: -79.3806,
  },
} as const;

/**
 * Routes API v2: WALK (Essentials) — Union Station -> CF Toronto Eaton Centre (~14 min, 1.15 km)
 */
export const GOOGLE_ROUTES_WALK_FIXTURE = {
  routes: [
    {
      distanceMeters: 1150,
      duration: "840s",
      staticDuration: "840s",
      legs: [
        {
          distanceMeters: 1150,
          duration: "840s",
          steps: [
            {
              distanceMeters: 1150,
              staticDuration: "840s",
              travelMode: "WALK",
              navigationInstruction: {
                instructions: "Walk north on Bay St toward Queen St W",
              },
            },
          ],
        },
      ],
    },
  ],
} as const;

/**
 * Routes API v2: TRANSIT (Essentials) — TTC Line 1 Yonge-University (~10 min total)
 */
export const GOOGLE_ROUTES_TRANSIT_FIXTURE = {
  routes: [
    {
      distanceMeters: 1280,
      duration: "600s",
      staticDuration: "600s",
      legs: [
        {
          distanceMeters: 1280,
          duration: "600s",
          steps: [
            {
              distanceMeters: 160,
              staticDuration: "120s",
              travelMode: "WALK",
              navigationInstruction: { instructions: "Walk to Union Station subway platform" },
            },
            {
              distanceMeters: 960,
              staticDuration: "300s",
              travelMode: "TRANSIT",
              transitDetails: {
                stopDetails: {
                  departureStop: { name: "Union Station" },
                  arrivalStop: { name: "Queen Station" },
                  departureTime: "2026-12-31T13:33:00Z",
                  arrivalTime: "2026-12-31T13:38:00Z",
                },
                headsign: "Finch Station",
                transitLine: {
                  name: "Line 1 (Yonge-University)",
                  nameShort: "1",
                  agencies: [{ name: "Toronto Transit Commission" }],
                  vehicle: { type: "SUBWAY" },
                },
                stopCount: 2,
              },
            },
            {
              distanceMeters: 160,
              staticDuration: "120s",
              travelMode: "WALK",
              navigationInstruction: { instructions: "Walk to CF Toronto Eaton Centre" },
            },
          ],
        },
      ],
    },
  ],
} as const;

/**
 * Routes API v2: TRANSIT (Essentials) — TTC 504 King streetcar (surface route matching alerts)
 */
export const GOOGLE_ROUTES_TRANSIT_504_FIXTURE = {
  routes: [
    {
      distanceMeters: 1450,
      duration: "1080s",
      staticDuration: "1080s",
      legs: [
        {
          distanceMeters: 1450,
          duration: "1080s",
          steps: [
            {
              distanceMeters: 100,
              staticDuration: "120s",
              travelMode: "WALK",
              navigationInstruction: { instructions: "Walk to King St W at Spadina Ave" },
            },
            {
              distanceMeters: 1200,
              staticDuration: "840s",
              travelMode: "TRANSIT",
              transitDetails: {
                stopDetails: {
                  departureStop: { name: "King St W at Spadina Ave" },
                  arrivalStop: { name: "King St W at Yonge St" },
                },
                headsign: "Distillery Loop",
                transitLine: {
                  name: "504 King",
                  nameShort: "504",
                  agencies: [{ name: "TTC" }],
                  vehicle: { type: "TRAM" },
                },
                stopCount: 5,
              },
            },
            {
              distanceMeters: 150,
              staticDuration: "120s",
              travelMode: "WALK",
              navigationInstruction: { instructions: "Walk north to Yonge-Dundas Square" },
            },
          ],
        },
      ],
    },
  ],
} as const;

/**
 * Routes API v2: TRANSIT (Essentials) — TTC Line 5 Eglinton (not published in gtfsrt.ttc.ca/trips/subway)
 */
export const GOOGLE_ROUTES_TRANSIT_LINE5_FIXTURE = {
  routes: [
    {
      distanceMeters: 2100,
      duration: "900s",
      staticDuration: "900s",
      legs: [
        {
          distanceMeters: 2100,
          duration: "900s",
          steps: [
            {
              distanceMeters: 150,
              staticDuration: "120s",
              travelMode: "WALK",
              navigationInstruction: { instructions: "Walk to Eglinton Station" },
            },
            {
              distanceMeters: 1800,
              staticDuration: "660s",
              travelMode: "TRANSIT",
              transitDetails: {
                stopDetails: {
                  departureStop: { name: "Eglinton Station" },
                  arrivalStop: { name: "Leaside Station" },
                },
                headsign: "Kennedy Station",
                transitLine: {
                  name: "Line 5 Eglinton",
                  nameShort: "5",
                  agencies: [{ name: "Toronto Transit Commission" }],
                  vehicle: { type: "LIGHT_RAIL" },
                },
                stopCount: 3,
              },
            },
            {
              distanceMeters: 150,
              staticDuration: "120s",
              travelMode: "WALK",
              navigationInstruction: { instructions: "Walk to destination" },
            },
          ],
        },
      ],
    },
  ],
} as const;

/**
 * Routes API v2: WALK (Essentials) — longer ~22 min walk (1.9 km) for Line 5 transit comparison
 */
export const GOOGLE_ROUTES_WALK_LONG_FIXTURE = {
  routes: [
    {
      distanceMeters: 1900,
      duration: "1320s",
      staticDuration: "1320s",
      legs: [
        {
          distanceMeters: 1900,
          duration: "1320s",
          steps: [
            {
              distanceMeters: 1900,
              staticDuration: "1320s",
              travelMode: "WALK",
              navigationInstruction: {
                instructions: "Walk east on Eglinton Ave E",
              },
            },
          ],
        },
      ],
    },
  ],
} as const;

/**
 * Routes API v2: TRANSIT (Essentials) — YRT / VIVA Blue bus rapid transit along Yonge St
 */
export const GOOGLE_ROUTES_TRANSIT_VIVA_BLUE_FIXTURE = {
  routes: [
    {
      distanceMeters: 6200,
      duration: "1200s",
      staticDuration: "1200s",
      legs: [
        {
          distanceMeters: 6200,
          duration: "1200s",
          steps: [
            {
              distanceMeters: 120,
              staticDuration: "120s",
              travelMode: "WALK",
              navigationInstruction: { instructions: "Walk to Finch GO Bus Terminal" },
            },
            {
              distanceMeters: 5900,
              staticDuration: "960s",
              travelMode: "TRANSIT",
              transitDetails: {
                stopDetails: {
                  departureStop: { name: "Finch GO Bus Terminal" },
                  arrivalStop: { name: "Richmond Hill Centre" },
                },
                headsign: "Newmarket Terminal",
                transitLine: {
                  name: "Viva Blue",
                  nameShort: "Viva Blue",
                  agencies: [{ name: "York Region Transit" }],
                  vehicle: { type: "BUS" },
                },
                stopCount: 6,
              },
            },
            {
              distanceMeters: 180,
              staticDuration: "120s",
              travelMode: "WALK",
              navigationInstruction: { instructions: "Walk to destination" },
            },
          ],
        },
      ],
    },
  ],
} as const;

/**
 * Routes API v2: DRIVE (Pro TRAFFIC_AWARE) — 11 min live traffic vs 8 min static (+3 min delay)
 */
export const GOOGLE_ROUTES_DRIVE_FIXTURE = {
  routes: [
    {
      distanceMeters: 1420,
      duration: "660s",
      staticDuration: "480s",
      legs: [
        {
          distanceMeters: 1420,
          duration: "660s",
          staticDuration: "480s",
        },
      ],
    },
  ],
} as const;

/**
 * Routes API v2: Empty routes payload (e.g. 2:30 AM overnight zero-transit service)
 */
export const GOOGLE_ROUTES_EMPTY_FIXTURE = {
  routes: [],
} as const;

/**
 * Google Maps Platform HTTP 429 quota/rate-limit error envelope
 */
export const GOOGLE_ERROR_429_FIXTURE = {
  error: {
    code: 429,
    message: "Quota exceeded for quota metric 'ComputeRoutesPro' and limit per minute.",
    status: "RESOURCE_EXHAUSTED",
  },
} as const;

/**
 * Google Maps Platform HTTP 500 internal error envelope
 */
export const GOOGLE_ERROR_500_FIXTURE = {
  error: {
    code: 500,
    message: "Internal error encountered.",
    status: "INTERNAL",
  },
} as const;
