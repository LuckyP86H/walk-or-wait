import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ApiError,
  AutocompleteResponse,
  CompareResponse,
  ResolvePlaceResponse,
} from "../../src/shared/types.ts";
import { redactSensitiveText, redactUrl, type WorkerEnv } from "../../src/worker/env.ts";
import { app, resetRateLimiter } from "../../src/worker/index.ts";
import { fetchGoogleRouteEstimate } from "../../src/worker/providers/google-maps.ts";
import { assessDisruption } from "../../src/worker/providers/jev.ts";
import {
  fetchTtcAlerts,
  getCachedTtcAlertsSnapshot,
  resetTtcAlertsCache,
} from "../../src/worker/providers/ttc-alerts.ts";
import {
  extractTtcSubwayRouteIds,
  fetchTtcSubway,
  getCachedTtcSubwaySnapshot,
  parseTtcSubwayText,
  resetTtcSubwayCache,
  TTC_SUBWAY_OMITTED_LINES,
} from "../../src/worker/providers/ttc-subway.ts";
import {
  fetchYrtAlerts,
  getCachedYrtAlertsSnapshot,
  parseYrtAlertsBinary,
  resetYrtAlertsCache,
} from "../../src/worker/providers/yrt-alerts.ts";
import type {
  TransitStatusResponse,
  TtcStatusResponse,
} from "../../src/worker/services/ttc-status.ts";
import {
  GOOGLE_ERROR_429_FIXTURE,
  GOOGLE_ERROR_500_FIXTURE,
  GOOGLE_PLACE_DETAILS_ESSENTIALS_FIXTURE,
  GOOGLE_PLACES_AUTOCOMPLETE_FIXTURE,
  GOOGLE_ROUTES_DRIVE_FIXTURE,
  GOOGLE_ROUTES_EMPTY_FIXTURE,
  GOOGLE_ROUTES_TRANSIT_504_FIXTURE,
  GOOGLE_ROUTES_TRANSIT_FIXTURE,
  GOOGLE_ROUTES_TRANSIT_LINE5_FIXTURE,
  GOOGLE_ROUTES_TRANSIT_VIVA_BLUE_FIXTURE,
  GOOGLE_ROUTES_WALK_FIXTURE,
  GOOGLE_ROUTES_WALK_LONG_FIXTURE,
  GTA_TEST_PLACES,
} from "../fixtures/google-routes.ts";
import {
  buildTtcAlertsTextFixture,
  buildTtcEmptyFlapFixture,
  buildTtcSubwayTextFixture,
  TTC_HTML_TRAP_FIXTURE,
} from "../fixtures/ttc-alerts.ts";
import {
  buildYrtAlertsBinaryFixture,
  buildYrtEmptyFlapBinaryFixture,
  YRT_HTML_TRAP_BYTES,
} from "../fixtures/yrt-alerts.ts";

const TEST_LIVE_KEY = "synthetic-google-live-key-do-not-leak-8472";
const TEST_JEV_KEY = "synthetic-jev-api-key-do-not-leak-9911";

const DEMO_ENV: WorkerEnv = {
  ENVIRONMENT: "test",
  WALK_OR_WAIT_DEMO_MODE: "true",
};

const LIVE_ENV: WorkerEnv = {
  ENVIRONMENT: "test",
  WALK_OR_WAIT_DEMO_MODE: "false",
  GOOGLE_MAPS_API_KEY: TEST_LIVE_KEY,
};

function postJson(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`https://local.test${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function textResponse(body: string, status = 200, contentType = "text/plain"): Response {
  return new Response(body, {
    status,
    headers: { "content-type": contentType },
  });
}

function binaryResponse(
  body: Uint8Array,
  status = 200,
  contentType = "application/x-google-protobuf",
): Response {
  const bytes = new Uint8Array(body);
  return new Response(bytes.buffer, {
    status,
    headers: { "content-type": contentType },
  });
}

describe("Walk-or-Wait Worker API Contract, ToS & Fault-Injection Suite (workerd)", () => {
  beforeEach(() => {
    resetRateLimiter();
    resetTtcAlertsCache();
    resetTtcSubwayCache();
    resetYrtAlertsCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe("Input validation, GTA bounds & rate limiting (SEC-04)", () => {
    it("rejects malformed JSON with 400 VALIDATION_ERROR", async () => {
      const req = new Request("https://local.test/api/compare", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-valid-json",
      });
      const res = await app.request(req, undefined, DEMO_ENV);
      expect(res.status).toBe(400);
      const err = (await res.json()) as ApiError;
      expect(err.code).toBe("VALIDATION_ERROR");
      expect(err.retryable).toBe(false);
    });

    it("rejects out-of-GTA coordinates with 400 OUT_OF_SERVICE_AREA", async () => {
      const res = await app.request(
        postJson("/api/compare", {
          origin: { label: "Montreal", coords: { lat: 45.5017, lng: -73.5673 } },
          destination: GTA_TEST_PLACES.unionStation,
        }),
        undefined,
        DEMO_ENV,
      );
      expect(res.status).toBe(400);
      const err = (await res.json()) as ApiError;
      expect(err.code).toBe("OUT_OF_SERVICE_AREA");
    });

    it("rejects identical origin and destination with 400 VALIDATION_ERROR", async () => {
      const res = await app.request(
        postJson("/api/compare", {
          origin: GTA_TEST_PLACES.unionStation,
          destination: GTA_TEST_PLACES.unionStation,
        }),
        undefined,
        DEMO_ENV,
      );
      expect(res.status).toBe(400);
      const err = (await res.json()) as ApiError;
      expect(err.code).toBe("VALIDATION_ERROR");
      expect(err.fieldErrors?.destination?.length).toBeGreaterThan(0);
    });

    it("returns 404 PLACE_NOT_FOUND for unknown demo place ID", async () => {
      const res = await app.request(
        postJson("/api/places/resolve", { placeId: "demo-unknown-stop" }),
        undefined,
        DEMO_ENV,
      );
      expect(res.status).toBe(404);
      const err = (await res.json()) as ApiError;
      expect(err.code).toBe("PLACE_NOT_FOUND");
    });

    it("enforces per-IP sliding window rate limit with 429 + Retry-After", async () => {
      const tightEnv: WorkerEnv = { ...DEMO_ENV, RATE_LIMIT_MAX_PER_MIN: "2" };
      const headers = { "cf-connecting-ip": "203.0.113.42" };

      const r1 = await app.request(
        postJson("/api/places/autocomplete", { query: "Union" }, headers),
        undefined,
        tightEnv,
      );
      const r2 = await app.request(
        postJson("/api/places/autocomplete", { query: "Eaton" }, headers),
        undefined,
        tightEnv,
      );
      const r3 = await app.request(
        postJson("/api/places/autocomplete", { query: "Finch" }, headers),
        undefined,
        tightEnv,
      );

      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(r3.status).toBe(429);
      expect(Number(r3.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
      const err = (await r3.json()) as ApiError;
      expect(err.code).toBe("RATE_LIMITED");
      expect(err.retryable).toBe(true);
    });

    it("uses the Cloudflare rate-limit binding when configured", async () => {
      const bindingEnv: WorkerEnv = {
        ...DEMO_ENV,
        PLACES_RATE_LIMITER: { limit: async () => ({ success: false }) },
      };
      const res = await app.request(
        postJson("/api/places/autocomplete", { query: "Union" }),
        undefined,
        bindingEnv,
      );
      expect(res.status).toBe(429);
      expect(Number(res.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    });
  });

  describe("Demo mode curated GTA scenarios & arbitrary coordinates", () => {
    it("autocompletes and resolves curated GTA places in demo mode", async () => {
      const autoRes = await app.request(
        postJson("/api/places/autocomplete", { query: "Union" }),
        undefined,
        DEMO_ENV,
      );
      expect(autoRes.status).toBe(200);
      const autoData = (await autoRes.json()) as AutocompleteResponse;
      expect(autoData.demoMode).toBe(true);
      expect(autoData.suggestions.some((s) => s.placeId === "demo-union-station")).toBe(true);

      const resolveRes = await app.request(
        postJson("/api/places/resolve", { placeId: "demo-union-station" }),
        undefined,
        DEMO_ENV,
      );
      expect(resolveRes.status).toBe(200);
      const resolved = (await resolveRes.json()) as ResolvePlaceResponse;
      expect(resolved.demoMode).toBe(true);
      expect(resolved.place.coords.lat).toBeCloseTo(43.6453, 3);
    });

    it("returns labeled simulated comparisons across all 5 curated routes plus arbitrary GTA coords", async () => {
      const routes = [
        {
          name: "Union -> Eaton (TTC short)",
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
          expectDegraded: false,
        },
        {
          name: "King & Spadina -> Yonge-Dundas (bunched 504 -> Walk)",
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
          expectDegraded: false,
        },
        {
          name: "Union -> Square One (GO vs Drive)",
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
          expectDegraded: false,
        },
        {
          name: "Finch -> Vaughan Metro (VIVA vs Drive)",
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
          expectDegraded: false,
        },
        {
          name: "St. George -> Bloor-Yonge (degraded Line 2 + alert)",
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
          expectDegraded: true,
        },
        {
          name: "Arbitrary GTA coordinates (High Park -> Distillery)",
          origin: { label: "High Park", coords: { lat: 43.6465, lng: -79.4637 } },
          destination: { label: "Distillery District", coords: { lat: 43.6503, lng: -79.3596 } },
          expectDegraded: false,
        },
      ];

      const fetchSpy = vi.fn(async () => textResponse("Should never fetch in demo mode", 500));
      vi.stubGlobal("fetch", fetchSpy);

      for (const route of routes) {
        const res = await app.request(
          postJson("/api/compare", { origin: route.origin, destination: route.destination }),
          undefined,
          DEMO_ENV,
        );
        expect(res.status, route.name).toBe(200);
        expect(res.headers.get("cache-control")).toBe("no-store");

        const data = (await res.json()) as CompareResponse;
        expect(data.demoMode).toBe(true);
        expect(data.liveTtcStatus).toBeUndefined();
        expect(data.estimates.length).toBe(3);
        expect(data.estimates.every((e) => e.freshness.source === "demo_fixture")).toBe(true);
        expect(data.recommendation.recommendedMode).not.toBeNull();
        expect(data.recommendation.dataBasis).toBe("simulated");
        expect(data.recommendation.confidence).not.toBe("clear");
        expect(data.recommendation.limitations.length).toBeGreaterThan(0);
        const drive = data.estimates.find((e) => e.mode === "drive");
        expect(drive?.doorToDoorMinutes).toBe(
          drive?.legs.reduce((n, leg) => n + leg.durationMinutes, 0),
        );
        if (route.expectDegraded) {
          expect(data.degradedNotices.length).toBeGreaterThan(0);
          expect(data.alerts.length).toBeGreaterThan(0);
        }
      }

      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("omits driving when preferences.includeDrive is false", async () => {
      const res = await app.request(
        postJson("/api/compare", {
          origin: GTA_TEST_PLACES.unionStation,
          destination: GTA_TEST_PLACES.eatonCentre,
          preferences: { includeDrive: false },
        }),
        undefined,
        DEMO_ENV,
      );
      expect(res.status).toBe(200);
      const data = (await res.json()) as CompareResponse;
      expect(data.estimates.map((e) => e.mode)).toEqual(["walk", "transit"]);
    });
  });

  describe("Live mode: Google Maps SKU/ToS contracts, zero caching & attribution (NFR-05, NFR-07, FR-09)", () => {
    it("includes the lead time to a later boarding and exposes the provider's stops and departure", async () => {
      const result = await fetchGoogleRouteEstimate({
        mode: "transit",
        origin: GTA_TEST_PLACES.unionStation,
        destination: GTA_TEST_PLACES.eatonCentre,
        departureTime: "2026-12-31T13:00:00Z",
        apiKey: TEST_LIVE_KEY,
        fetchImpl: async () => jsonResponse(GOOGLE_ROUTES_TRANSIT_FIXTURE),
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.waitMinutes).toBe(31);
        expect(result.data.doorToDoorMinutes).toBeGreaterThanOrEqual(38);
        expect(result.data.legs.find((l) => l.kind === "ride")).toMatchObject({
          stopName: "Union Station",
          arrivalStop: "Queen Station",
          departureTime: "2026-12-31T13:33:00Z",
        });
      }
    });

    it("merges adjacent walking steps before rounding without merging across a ride", async () => {
      const route = GOOGLE_ROUTES_TRANSIT_FIXTURE.routes[0];
      const leg = route.legs[0];
      const walkSteps = Array.from({ length: 5 }, () => ({
        travelMode: "WALK",
        staticDuration: "24s",
      }));
      const result = await fetchGoogleRouteEstimate({
        mode: "transit",
        origin: GTA_TEST_PLACES.unionStation,
        destination: GTA_TEST_PLACES.eatonCentre,
        departureTime: "2026-12-31T13:30:00Z",
        apiKey: TEST_LIVE_KEY,
        fetchImpl: async () =>
          jsonResponse({
            routes: [
              {
                ...route,
                legs: [
                  {
                    ...leg,
                    // Provider step durations can exceed the scheduled ride (observed live: 608s vs 327s).
                    steps: [
                      ...walkSteps,
                      { ...leg.steps[1], staticDuration: "608s" },
                      ...walkSteps,
                    ],
                  },
                ],
              },
            ],
          }),
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.doorToDoorMinutes).toBe(10);
        expect(result.data.waitMinutes).toBe(1);
        expect(result.data.legs.map((l) => [l.kind, l.durationMinutes])).toEqual([
          ["walk", 2],
          ["wait", 1],
          ["ride", 5],
          ["walk", 2],
        ]);
        expect(result.data.legs[0]?.label).toBe("Walk to Union Station");
      }
    });

    it("shows the wait at a transfer so the legs account for the whole trip", async () => {
      const route = GOOGLE_ROUTES_TRANSIT_FIXTURE.routes[0];
      const leg = route.legs[0];
      const ride = leg.steps[1];
      const second = {
        ...ride,
        transitDetails: {
          ...ride.transitDetails,
          stopDetails: {
            departureStop: { name: "Queen Station" },
            arrivalStop: { name: "Dundas Station" },
            departureTime: "2026-12-31T13:45:00Z",
            arrivalTime: "2026-12-31T13:50:00Z",
          },
        },
      };
      const result = await fetchGoogleRouteEstimate({
        mode: "transit",
        origin: GTA_TEST_PLACES.unionStation,
        destination: GTA_TEST_PLACES.eatonCentre,
        departureTime: "2026-12-31T13:30:00Z",
        apiKey: TEST_LIVE_KEY,
        fetchImpl: async () =>
          jsonResponse({
            routes: [
              {
                ...route,
                legs: [
                  {
                    ...leg,
                    steps: [
                      leg.steps[0],
                      ride,
                      { travelMode: "WALK", staticDuration: "60s" },
                      second,
                      leg.steps[2],
                    ],
                  },
                ],
              },
            ],
          }),
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        const legs = result.data.legs.map((l) => [l.kind, l.durationMinutes]);
        expect(legs).toEqual([
          ["walk", 2],
          ["wait", 1],
          ["ride", 5],
          ["walk", 1],
          ["wait", 6],
          ["ride", 5],
          ["walk", 2],
        ]);
        expect(result.data.doorToDoorMinutes).toBe(22);
        expect(result.data.waitMinutes).toBe(1);
        expect(result.data.transferCount).toBe(1);
      }
    });

    it("reports sanitized Jev failure categories and never calls for an unmatched alert", async () => {
      const alerts = [
        {
          id: "test",
          agency: "TTC" as const,
          severity: "minor" as const,
          headline: "Route 504 delay",
          affectedRoutes: ["504"],
          observedAt: new Date().toISOString(),
        },
      ];
      const failure = vi.fn();
      const cases = [
        [
          async () =>
            new Response(null, { status: 302, headers: { location: "https://example.com/" } }),
          { reason: "http_error", httpStatus: 302 },
        ],
        [
          async () => jsonResponse({ error: "test-key" }, 401),
          { reason: "http_error", httpStatus: 401 },
        ],
        [async () => textResponse("not-json"), { reason: "invalid_json" }],
        [
          async () => jsonResponse({ answers: { disruption: { type: "noul", noul: 1.2 } } }),
          { reason: "invalid_answer" },
        ],
        [
          async () => {
            throw new DOMException("test-key", "TimeoutError");
          },
          { reason: "timeout" },
        ],
        [
          async () => {
            throw new TypeError("test-key");
          },
          { reason: "network_error" },
        ],
      ] as const;
      for (const [fetchStub, expected] of cases) {
        expect(await assessDisruption(alerts, "test-key", fetchStub, failure)).toEqual({
          status: "unavailable",
        });
        expect(failure).toHaveBeenLastCalledWith(expected);
      }
      const unused = vi.fn();
      expect(await assessDisruption([], "test-key", unused, failure)).toEqual({
        status: "no_alert",
      });
      expect(unused).not.toHaveBeenCalled();
    });
    it("enforces Places Essentials FieldMask (NEVER displayName) and returns resolved GTA place", async () => {
      let capturedDetailsFieldMask = "";
      let capturedApiKeyHeader = "";

      const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const headers = new Headers(init?.headers);

        if (url.includes("places:autocomplete")) {
          return jsonResponse(GOOGLE_PLACES_AUTOCOMPLETE_FIXTURE);
        }
        if (url.includes("places.googleapis.com/v1/places/")) {
          capturedDetailsFieldMask = headers.get("x-goog-fieldmask") ?? "";
          capturedApiKeyHeader = headers.get("x-goog-api-key") ?? "";
          return jsonResponse(GOOGLE_PLACE_DETAILS_ESSENTIALS_FIXTURE);
        }
        return textResponse("Unexpected URL", 500);
      });
      vi.stubGlobal("fetch", fetchStub);

      const autoRes = await app.request(
        postJson("/api/places/autocomplete", {
          query: "Union",
          sessionToken: "11111111-2222-4333-8444-555555555555",
        }),
        undefined,
        LIVE_ENV,
      );
      expect(autoRes.status).toBe(200);
      const autoData = (await autoRes.json()) as AutocompleteResponse;
      expect(autoData.demoMode).toBe(false);
      expect(autoData.suggestions[0]?.placeId).toBe("ChIJ-test-union-station");

      const resolveRes = await app.request(
        postJson("/api/places/resolve", {
          placeId: "ChIJ-test-union-station",
          sessionToken: "11111111-2222-4333-8444-555555555555",
          label: "Union Station",
        }),
        undefined,
        LIVE_ENV,
      );
      expect(resolveRes.status).toBe(200);

      // Hard SKU guardrail: Essentials only, NEVER displayName ($17/1k Pro trap)
      expect(capturedDetailsFieldMask).toBe("id,location,formattedAddress");
      expect(capturedDetailsFieldMask.toLowerCase()).not.toContain("displayname");
      expect(capturedApiKeyHeader).toBe(TEST_LIVE_KEY);

      const resolved = (await resolveRes.json()) as ResolvePlaceResponse;
      expect(resolved.demoMode).toBe(false);
      expect(resolved.place.coords).toEqual({ lat: 43.6453, lng: -79.3806 });
    });

    it("executes live parallel compare with zero Google route caching, attaches Google + TTC attributions, and matches active TTC 504 alerts", async () => {
      let googleRouteCallCount = 0;
      let judgmentCalls = 0;
      const failureLog = vi.spyOn(console, "warn").mockImplementation(() => {});
      const requestLog = vi.spyOn(console, "info").mockImplementation(() => {});
      const nowSec = Math.floor(Date.now() / 1000);

      const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

        if (url.includes("routes.googleapis.com/directions/v2:computeRoutes")) {
          googleRouteCallCount += 1;
          const body = JSON.parse(String(init?.body ?? "{}")) as { travelMode?: string };
          if (body.travelMode === "WALK") {
            return jsonResponse(GOOGLE_ROUTES_WALK_FIXTURE);
          }
          if (body.travelMode === "TRANSIT") {
            return jsonResponse(GOOGLE_ROUTES_TRANSIT_504_FIXTURE);
          }
          return jsonResponse(GOOGLE_ROUTES_DRIVE_FIXTURE);
        }

        if (url.includes("gtfsrt.ttc.ca/alerts")) {
          return textResponse(buildTtcAlertsTextFixture(nowSec - 15));
        }

        if (url.includes("gtfsrt.ttc.ca/trips/subway")) {
          return textResponse(buildTtcSubwayTextFixture(nowSec - 10));
        }

        if (url === "https://api.typesafe.ai/v1/systemone") {
          judgmentCalls++;
          expect(init?.redirect).toBe("manual");
          expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-jev");
          const request = JSON.parse(String(init?.body));
          expect(Object.keys(request.state)).toEqual(["publicAlerts"]);
          expect(request.questions.disruption.type).toBe("noul");
          return judgmentCalls === 1
            ? jsonResponse({ answers: { disruption: { type: "noul", noul: 0.92 } } })
            : jsonResponse({ error: "must not log test-jev" }, 401);
        }

        return textResponse("Unexpected URL", 500);
      });
      vi.stubGlobal("fetch", fetchStub);

      const reqBody = {
        origin: GTA_TEST_PLACES.kingSpadina,
        destination: GTA_TEST_PLACES.yongeDundas,
      };

      const res1 = await app.request(postJson("/api/compare", reqBody), undefined, {
        ...LIVE_ENV,
        TYPESAFE_API_KEY: "test-jev",
      });
      expect(res1.status).toBe(200);
      expect(res1.headers.get("cache-control")).toBe("no-store");

      const data1 = (await res1.json()) as CompareResponse;
      expect(data1.demoMode).toBe(false);
      expect(data1.recommendation.alertJudgment).toEqual({ status: "assessed", probability: 0.92 });
      // Walk (14 min) overlaps Drive (14-19 min with parking uncertainty), so strict calibration never claims "clear"
      expect(data1.recommendation.confidence).toBe("close_call");
      expect(data1.recommendation.confidence).not.toBe("clear");
      expect(data1.liveTtcStatus).toMatchObject({
        alertsCount: 4,
        subwayLiveLines: ["1", "2", "4", "6"],
      });
      expect(data1.liveTtcStatus?.freshness.status).toBe("live");
      expect(data1.liveTtcStatus?.note).toContain("Line 5 Eglinton");
      for (const score of data1.recommendation.scores) {
        if (score.available && score.rawMinutes !== null) {
          expect(score.minMinutes).toBeLessThanOrEqual(score.rawMinutes);
          expect(score.maxMinutes).toBeGreaterThanOrEqual(score.rawMinutes);
        }
      }
      expect(data1.estimates.find((e) => e.mode === "drive")?.doorToDoorMinutes).toBe(16);
      expect(
        data1.estimates.find((e) => e.mode === "transit")?.legs.find((l) => l.kind === "ride"),
      ).toMatchObject({
        lineShortName: "504",
        stopName: "King St W at Spadina Ave",
        arrivalStop: "King St W at Yonge St",
      });
      expect(
        data1.attributions.some((a) => a.provider === "Google Maps" && a.termsUrl && a.privacyUrl),
      ).toBe(true);
      expect(data1.attributions.some((a) => a.provider === "TTC Open Data")).toBe(true);
      expect(data1.alerts.some((a) => a.affectedRoutes.includes("504"))).toBe(true);
      expect(
        data1.estimates.every((e) =>
          e.externalMapUrl?.startsWith("https://www.google.com/maps/dir/"),
        ),
      ).toBe(true);

      // Call a second time: Google Routes must NEVER be served from cache (3 more Routes calls = 6 total)
      const res2 = await app.request(postJson("/api/compare", reqBody), undefined, LIVE_ENV);
      expect(res2.status).toBe(200);
      expect(googleRouteCallCount).toBe(6);
      expect(judgmentCalls).toBe(1);

      const failed = await app.request(postJson("/api/compare", reqBody), undefined, {
        ...LIVE_ENV,
        TYPESAFE_API_KEY: "test-jev",
      });
      expect(failed.status).toBe(200);
      const failedData = (await failed.json()) as CompareResponse;
      const baseline = (await res2.json()) as CompareResponse;
      expect(failedData.recommendation.alertJudgment).toEqual({ status: "unavailable" });
      expect(failedData.recommendation.recommendedMode).toBe(
        baseline.recommendation.recommendedMode,
      );
      const failure = JSON.parse(String(failureLog.mock.calls.at(-1)?.[0]));
      expect(failure).toEqual({
        event: "jev.assessment_failed",
        requestId: failedData.requestId,
        reason: "http_error",
        httpStatus: 401,
        durationMs: expect.any(Number),
      });
      expect(JSON.parse(String(requestLog.mock.calls.at(-1)?.[0]))).toMatchObject({
        requestId: failedData.requestId,
        jevKeyConfigured: true,
        jevOutcome: "unavailable",
        degradedCount: 1,
      });
    });
    it("downgrades TTC Line 5 Eglinton live comparisons to scheduled SUBWAY_NO_LIVE with calibrated confidence", async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

          if (url.includes("routes.googleapis.com/directions/v2:computeRoutes")) {
            const body = JSON.parse(String(init?.body ?? "{}")) as { travelMode?: string };
            if (body.travelMode === "WALK") {
              return jsonResponse(GOOGLE_ROUTES_WALK_LONG_FIXTURE);
            }
            if (body.travelMode === "TRANSIT") {
              return jsonResponse(GOOGLE_ROUTES_TRANSIT_LINE5_FIXTURE);
            }
            return jsonResponse({
              routes: [
                {
                  distanceMeters: 2400,
                  duration: "1260s",
                  staticDuration: "1080s",
                  legs: [{ distanceMeters: 2400, duration: "1260s", staticDuration: "1080s" }],
                },
              ],
            });
          }

          if (url.includes("gtfsrt.ttc.ca/alerts")) {
            return textResponse(buildTtcAlertsTextFixture(nowSec - 10));
          }
          if (url.includes("gtfsrt.ttc.ca/trips/subway")) {
            return textResponse(buildTtcSubwayTextFixture(nowSec - 8));
          }
          return textResponse("Unexpected URL", 500);
        }),
      );

      const res = await app.request(
        postJson("/api/compare", {
          origin: { label: "Eglinton Station", coords: { lat: 43.7066, lng: -79.3983 } },
          destination: { label: "Leaside Station", coords: { lat: 43.7115, lng: -79.3765 } },
        }),
        undefined,
        LIVE_ENV,
      );

      expect(res.status).toBe(200);
      const data = (await res.json()) as CompareResponse;
      const transit = data.estimates.find((e) => e.mode === "transit");
      expect(transit?.status).toBe("available");
      expect(transit?.freshness.status).toBe("scheduled");
      expect(transit?.freshness.degradedReason).toBe("SUBWAY_NO_LIVE");
      expect(data.degradedNotices.some((n) => /line 5 eglinton/i.test(n))).toBe(true);
      expect(data.recommendation.recommendedMode).toBe("transit");
      expect(data.recommendation.confidence).not.toBe("clear");
      expect(data.recommendation.dataBasis).not.toBe("live");
      expect(data.recommendation.limitations.some((l) => /published schedule/i.test(l))).toBe(true);
      expect(data.liveTtcStatus?.subwayLiveLines).toEqual(["1", "2", "4", "6"]);
    });
  });

  describe("TTC Alerts Anti-Flap LKG Cache Guard & HTML-on-200 Trap (NFR-04)", () => {
    it("rejects 0-entity empty flap snapshot within 90s TTL and retains LKG alerts", async () => {
      const t0 = new Date("2026-12-31T13:30:00.000Z");
      const t0Sec = Math.floor(t0.getTime() / 1000);

      const first = await fetchTtcAlerts({
        now: t0,
        fetchImpl: vi.fn(async () => textResponse(buildTtcAlertsTextFixture(t0Sec - 10))),
      });
      expect(first.ok).toBe(true);
      if (first.ok) {
        expect(first.data.length).toBe(4);
        expect(first.freshness.status).toBe("live");
        expect(first.data.find((a) => a.id === "ttc-alert-line1-shuttle")?.severity).toBe("severe");
      }

      // 15 seconds later: upstream flaps to 0-entity empty header
      const t1 = new Date("2026-12-31T13:30:15.000Z");
      const t1Sec = Math.floor(t1.getTime() / 1000);
      const flapped = await fetchTtcAlerts({
        now: t1,
        bypassFreshCache: true,
        fetchImpl: vi.fn(async () => textResponse(buildTtcEmptyFlapFixture(t1Sec))),
      });

      expect(flapped.ok).toBe(true);
      if (flapped.ok) {
        expect(flapped.data.length).toBe(4);
        expect(flapped.freshness.status).toBe("stale");
        expect(flapped.freshness.degradedReason).toBe("FEED_FLAP_LKG");
      }
      expect(getCachedTtcAlertsSnapshot()?.alerts.length).toBe(4);
    });

    it("rejects HTML-on-200 error trap cleanly with INVALID_RESPONSE when cache is cold", async () => {
      const result = await fetchTtcAlerts({
        fetchImpl: vi.fn(async () => textResponse(TTC_HTML_TRAP_FIXTURE, 200, "text/html")),
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("INVALID_RESPONSE");
        expect(result.provider).toBe("ttc_alerts");
      }
    });
  });

  describe("TTC Subway Provider, Anti-Flap LKG Guard & GET /api/ttc/status", () => {
    it("parses GTFS-RT subway trips for Lines 1, 2, 4, 6 and extracts rapid-transit line IDs cleanly", () => {
      const nowSec = 1_767_187_800;
      const parsed = parseTtcSubwayText(buildTtcSubwayTextFixture(nowSec));
      expect(parsed.hasHeader).toBe(true);
      expect(parsed.headerTimestampSec).toBe(nowSec);
      expect(parsed.activeLines).toEqual(["1", "2", "4", "6"]);
      expect(parsed.lineTripCounts).toEqual({ "1": 1, "2": 1, "4": 1, "6": 1 });
      expect(parsed.trips.length).toBe(4);
      expect(parsed.stopUpdateCount).toBe(5);
      expect(parsed.trips[0]).toMatchObject({
        entityId: "1|N|train-101",
        tripId: "trip-line1-101",
        routeId: "1",
        direction: "N",
        vehicleId: "veh-101",
      });

      expect(parseTtcSubwayText(TTC_HTML_TRAP_FIXTURE).hasHeader).toBe(false);

      const line5Routes = extractTtcSubwayRouteIds({
        mode: "transit",
        status: "available",
        doorToDoorMinutes: 15,
        distanceMeters: 2100,
        freshness: {
          status: "live",
          source: "google_routes",
          observedAt: new Date(nowSec * 1000).toISOString(),
          ageSec: 0,
        },
        legs: [
          {
            kind: "ride",
            durationMinutes: 11,
            label: "Line 5 Eglinton",
            agency: "TTC",
            lineShortName: "5",
          },
          {
            kind: "ride",
            durationMinutes: 4,
            label: "504 King",
            agency: "TTC",
            lineShortName: "504",
          },
        ],
      });
      expect(line5Routes).toEqual(["5"]);
    });

    it("protects against 0-entity subway flaps within 90s LKG TTL and rejects HTML-on-200 traps", async () => {
      const t0 = new Date("2026-12-31T13:30:00.000Z");
      const t0Sec = Math.floor(t0.getTime() / 1000);

      const first = await fetchTtcSubway({
        now: t0,
        fetchImpl: vi.fn(async () => textResponse(buildTtcSubwayTextFixture(t0Sec - 10))),
      });
      expect(first.ok).toBe(true);
      if (first.ok) {
        expect(first.data.activeLines).toEqual(["1", "2", "4", "6"]);
        expect(first.data.omittedLines).toEqual([...TTC_SUBWAY_OMITTED_LINES]);
        expect(first.data.tripCount).toBe(4);
        expect(first.data.stopUpdateCount).toBe(5);
        expect(first.freshness.status).toBe("live");
        expect(first.data.limitationNote).toContain("Line 5 Eglinton");
      }

      // 15 seconds later: upstream flaps to 0-entity empty header
      const t1 = new Date("2026-12-31T13:30:15.000Z");
      const t1Sec = Math.floor(t1.getTime() / 1000);
      const flapped = await fetchTtcSubway({
        now: t1,
        bypassFreshCache: true,
        fetchImpl: vi.fn(async () => textResponse(buildTtcEmptyFlapFixture(t1Sec))),
      });
      expect(flapped.ok).toBe(true);
      if (flapped.ok) {
        expect(flapped.data.activeLines).toEqual(["1", "2", "4", "6"]);
        expect(flapped.data.tripCount).toBe(4);
        expect(flapped.freshness.status).toBe("stale");
        expect(flapped.freshness.degradedReason).toBe("FEED_FLAP_LKG");
      }
      expect(getCachedTtcSubwaySnapshot()?.data.tripCount).toBe(4);

      // Cold cache HTML-on-200 error trap
      resetTtcSubwayCache();
      const htmlTrap = await fetchTtcSubway({
        fetchImpl: vi.fn(async () => textResponse(TTC_HTML_TRAP_FIXTURE, 200, "text/html")),
      });
      expect(htmlTrap.ok).toBe(false);
      if (!htmlTrap.ok) {
        expect(htmlTrap.code).toBe("INVALID_RESPONSE");
        expect(htmlTrap.provider).toBe("ttc_gtfsrt");
      }
    });

    it("serves GET /api/ttc/status with parallel alerts + subway coverage, Line 5 & Phase 2 limitations, and handles partial/total outages", async () => {
      const nowSec = Math.floor(Date.now() / 1000);

      // 1. Healthy parallel feeds (works even under DEMO_ENV since TTC open data is keyless)
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const url =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url.includes("gtfsrt.ttc.ca/alerts")) {
            return textResponse(buildTtcAlertsTextFixture(nowSec - 12));
          }
          if (url.includes("gtfsrt.ttc.ca/trips/subway")) {
            return textResponse(buildTtcSubwayTextFixture(nowSec - 8));
          }
          return textResponse("Unexpected URL", 500);
        }),
      );

      const healthyRes = await app.request(
        new Request("https://local.test/api/ttc/status"),
        undefined,
        DEMO_ENV,
      );
      expect(healthyRes.status).toBe(200);
      expect(healthyRes.headers.get("cache-control")).toBe("no-store");
      expect(healthyRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(healthyRes.headers.get("x-frame-options")).toBe("DENY");
      expect(healthyRes.headers.get("permissions-policy")).toBe(
        "geolocation=(self), camera=(), microphone=()",
      );

      const healthy = (await healthyRes.json()) as TtcStatusResponse;
      expect(healthy.ok).toBe(true);
      expect(healthy.service).toBe("walk-or-wait");
      expect(healthy.liveTtcStatus.alertsCount).toBe(4);
      expect(healthy.liveTtcStatus.subwayLiveLines).toEqual(["1", "2", "4", "6"]);
      expect(healthy.liveTtcStatus.freshness.status).toBe("live");
      expect(healthy.subway.activeLines).toEqual(["1", "2", "4", "6"]);
      expect(healthy.subway.lineTripCounts).toEqual({ "1": 1, "2": 1, "4": 1, "6": 1 });
      expect(healthy.subway.omittedLines).toEqual(["5"]);
      expect(healthy.subway.tripCount).toBe(4);
      expect(healthy.subway.stopUpdateCount).toBe(5);
      expect(healthy.limitations.some((l) => /line 5 eglinton/i.test(l))).toBe(true);
      expect(healthy.limitations.some((l) => /phase 2/i.test(l))).toBe(true);
      expect(healthy.attributions.some((a) => a.provider === "TTC Open Data")).toBe(true);

      // 2. Partial failure: subway feed 503 while alerts remain healthy -> still 200 with limitation
      resetTtcAlertsCache();
      resetTtcSubwayCache();
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const url =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url.includes("gtfsrt.ttc.ca/alerts")) {
            return textResponse(buildTtcAlertsTextFixture(nowSec - 10));
          }
          return textResponse("Subway feed temporarily down", 503);
        }),
      );

      const partialRes = await app.request(
        new Request("https://local.test/api/ttc/status"),
        undefined,
        LIVE_ENV,
      );
      expect(partialRes.status).toBe(200);
      const partial = (await partialRes.json()) as TtcStatusResponse;
      expect(partial.liveTtcStatus.alertsCount).toBe(4);
      expect(partial.subway.activeLines).toEqual([]);
      expect(partial.subway.freshness.status).toBe("unavailable");
      expect(
        partial.limitations.some((l) =>
          /subway train tracking is temporarily unavailable/i.test(l),
        ),
      ).toBe(true);

      // 3. Total TTC feed outage -> explicit 503 UPSTREAMS_UNAVAILABLE with Retry-After
      resetTtcAlertsCache();
      resetTtcSubwayCache();
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => textResponse("Service unavailable", 503)),
      );

      const outageRes = await app.request(
        new Request("https://local.test/api/ttc/status"),
        undefined,
        LIVE_ENV,
      );
      expect(outageRes.status).toBe(503);
      expect(Number(outageRes.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
      const err = (await outageRes.json()) as ApiError;
      expect(err.code).toBe("UPSTREAMS_UNAVAILABLE");
      expect(err.retryable).toBe(true);
    });
  });

  describe("YRT / VIVA Binary Protobuf Alerts, Single-Flight Coalescing, GET /api/transit/status & Security Headers", () => {
    it("decodes binary GTFS-RT YRT/VIVA alerts, protects 0-entity flaps via 90s LKG guard, and rejects HTML-on-200", async () => {
      const t0 = new Date("2026-12-31T13:30:00.000Z");
      const t0Sec = Math.floor(t0.getTime() / 1000);

      const parsed = parseYrtAlertsBinary(buildYrtAlertsBinaryFixture(t0Sec - 10), t0);
      expect(parsed.hasHeader).toBe(true);
      expect(parsed.headerTimestampSec).toBe(t0Sec - 10);
      expect(parsed.alerts.length).toBe(2);
      expect(parsed.alerts[0]).toMatchObject({
        id: "yrt-alert-viva-blue-delay",
        agency: "VIVA",
        severity: "major",
        affectedRoutes: ["601"],
      });
      expect(parsed.alerts[1]).toMatchObject({
        id: "yrt-alert-route-99-detour",
        agency: "YRT",
        severity: "minor",
        affectedRoutes: ["99"],
      });
      expect(parseYrtAlertsBinary(YRT_HTML_TRAP_BYTES, t0).hasHeader).toBe(false);

      const first = await fetchYrtAlerts({
        now: t0,
        fetchImpl: vi.fn(async () => binaryResponse(buildYrtAlertsBinaryFixture(t0Sec - 10))),
      });
      expect(first.ok).toBe(true);
      if (first.ok) {
        expect(first.data.length).toBe(2);
        expect(first.freshness.status).toBe("live");
        expect(first.freshness.source).toBe("yrt_gtfsrt");
      }

      // 20 seconds later: upstream flaps to 0-entity empty protobuf -> retains LKG alerts
      const t1 = new Date("2026-12-31T13:30:20.000Z");
      const t1Sec = Math.floor(t1.getTime() / 1000);
      const flapped = await fetchYrtAlerts({
        now: t1,
        bypassFreshCache: true,
        fetchImpl: vi.fn(async () => binaryResponse(buildYrtEmptyFlapBinaryFixture(t1Sec))),
      });
      expect(flapped.ok).toBe(true);
      if (flapped.ok) {
        expect(flapped.data.length).toBe(2);
        expect(flapped.freshness.status).toBe("stale");
        expect(flapped.freshness.degradedReason).toBe("FEED_FLAP_LKG");
      }
      expect(getCachedYrtAlertsSnapshot()?.alerts.length).toBe(2);

      // Cold cache HTML-on-200 error trap
      resetYrtAlertsCache();
      const htmlTrap = await fetchYrtAlerts({
        fetchImpl: vi.fn(async () => binaryResponse(YRT_HTML_TRAP_BYTES, 200, "text/html")),
      });
      expect(htmlTrap.ok).toBe(false);
      if (!htmlTrap.ok) {
        expect(htmlTrap.code).toBe("INVALID_RESPONSE");
        expect(htmlTrap.provider).toBe("yrt_gtfsrt");
      }
    });

    it("coalesces concurrent cold fetches via in-flight single-flight deduplication across TTC & YRT providers", async () => {
      const now = new Date("2026-12-31T13:30:00.000Z");
      const nowSec = Math.floor(now.getTime() / 1000);

      let ttcAlertsCalls = 0;
      const ttcAlertsFetch = vi.fn(async () => {
        ttcAlertsCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 15));
        return textResponse(buildTtcAlertsTextFixture(nowSec - 5));
      });
      const [a1, a2] = await Promise.all([
        fetchTtcAlerts({ now, fetchImpl: ttcAlertsFetch }),
        fetchTtcAlerts({ now, fetchImpl: ttcAlertsFetch }),
      ]);
      expect(ttcAlertsCalls).toBe(1);
      expect(a1.ok && a2.ok).toBe(true);

      let ttcSubwayCalls = 0;
      const ttcSubwayFetch = vi.fn(async () => {
        ttcSubwayCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 15));
        return textResponse(buildTtcSubwayTextFixture(nowSec - 5));
      });
      const [s1, s2] = await Promise.all([
        fetchTtcSubway({ now, fetchImpl: ttcSubwayFetch }),
        fetchTtcSubway({ now, fetchImpl: ttcSubwayFetch }),
      ]);
      expect(ttcSubwayCalls).toBe(1);
      expect(s1.ok && s2.ok).toBe(true);

      let yrtAlertsCalls = 0;
      const yrtAlertsFetch = vi.fn(async () => {
        yrtAlertsCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 15));
        return binaryResponse(buildYrtAlertsBinaryFixture(nowSec - 5));
      });
      const [y1, y2] = await Promise.all([
        fetchYrtAlerts({ now, fetchImpl: yrtAlertsFetch }),
        fetchYrtAlerts({ now, fetchImpl: yrtAlertsFetch }),
      ]);
      expect(yrtAlertsCalls).toBe(1);
      expect(y1.ok && y2.ok).toBe(true);
    });

    it("serves GTA-wide GET /api/transit/status with TTC + YRT/VIVA feeds, lineTripCounts, and partial/total outage handling", async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const url =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url.includes("gtfsrt.ttc.ca/alerts")) {
            return textResponse(buildTtcAlertsTextFixture(nowSec - 10));
          }
          if (url.includes("gtfsrt.ttc.ca/trips/subway")) {
            return textResponse(buildTtcSubwayTextFixture(nowSec - 8));
          }
          if (url.includes("rtu.york.ca/gtfsrealtime/ServiceAlerts")) {
            return binaryResponse(buildYrtAlertsBinaryFixture(nowSec - 6));
          }
          return textResponse("Unexpected URL", 500);
        }),
      );

      const res = await app.request(
        new Request("https://local.test/api/transit/status"),
        undefined,
        DEMO_ENV,
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("permissions-policy")).toBe(
        "geolocation=(self), camera=(), microphone=()",
      );
      expect(res.headers.get("cache-control")).toBe("no-store");

      const body = (await res.json()) as TransitStatusResponse;
      expect(body.ok).toBe(true);
      expect(body.agencies.ttc.alertsCount).toBe(4);
      expect(body.agencies.ttc.subway.activeLines).toEqual(["1", "2", "4", "6"]);
      expect(body.agencies.ttc.subway.lineTripCounts).toEqual({
        "1": 1,
        "2": 1,
        "4": 1,
        "6": 1,
      });
      expect(body.agencies.ttc.subway.omittedLines).toEqual(["5"]);
      expect(body.agencies.yrtViva.alertsCount).toBe(2);
      expect(body.agencies.yrtViva.freshness.status).toBe("live");
      expect(body.alerts.length).toBe(6);
      expect(body.attributions.some((a) => a.provider === "TTC Open Data")).toBe(true);
      expect(body.attributions.some((a) => a.provider === "YRT / VIVA")).toBe(true);
      expect(body.limitations.some((l) => /line 5 eglinton/i.test(l))).toBe(true);
      expect(body.limitations.some((l) => /go transit/i.test(l))).toBe(true);

      // Partial outage: YRT 503 while TTC remains live -> still 200 with YRT limitation
      resetTtcAlertsCache();
      resetTtcSubwayCache();
      resetYrtAlertsCache();
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const url =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url.includes("gtfsrt.ttc.ca/alerts")) {
            return textResponse(buildTtcAlertsTextFixture(nowSec - 10));
          }
          if (url.includes("gtfsrt.ttc.ca/trips/subway")) {
            return textResponse(buildTtcSubwayTextFixture(nowSec - 8));
          }
          return textResponse("YRT feed unavailable", 503);
        }),
      );

      const partialRes = await app.request(
        new Request("https://local.test/api/transit/status"),
        undefined,
        LIVE_ENV,
      );
      expect(partialRes.status).toBe(200);
      const partial = (await partialRes.json()) as TransitStatusResponse;
      expect(partial.agencies.ttc.alertsCount).toBe(4);
      expect(partial.agencies.yrtViva.freshness.status).toBe("unavailable");
      expect(
        partial.limitations.some((l) =>
          /yrt\/viva service alerts are temporarily unavailable/i.test(l),
        ),
      ).toBe(true);

      // Total GTA transit feed outage -> explicit 503 UPSTREAMS_UNAVAILABLE
      resetTtcAlertsCache();
      resetTtcSubwayCache();
      resetYrtAlertsCache();
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => textResponse("Service unavailable", 503)),
      );
      const outageRes = await app.request(
        new Request("https://local.test/api/transit/status"),
        undefined,
        LIVE_ENV,
      );
      expect(outageRes.status).toBe(503);
      expect(Number(outageRes.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    });

    it("matches live YRT/VIVA alerts (Viva Blue <-> route 601) and attaches YRT / VIVA attribution on live /api/compare", async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url.includes("routes.googleapis.com/directions/v2:computeRoutes")) {
            const body = JSON.parse(String(init?.body ?? "{}")) as { travelMode?: string };
            if (body.travelMode === "WALK") {
              return jsonResponse(GOOGLE_ROUTES_WALK_LONG_FIXTURE);
            }
            if (body.travelMode === "TRANSIT") {
              return jsonResponse(GOOGLE_ROUTES_TRANSIT_VIVA_BLUE_FIXTURE);
            }
            return jsonResponse(GOOGLE_ROUTES_DRIVE_FIXTURE);
          }
          if (url.includes("gtfsrt.ttc.ca/alerts")) {
            return textResponse(buildTtcAlertsTextFixture(nowSec - 10));
          }
          if (url.includes("gtfsrt.ttc.ca/trips/subway")) {
            return textResponse(buildTtcSubwayTextFixture(nowSec - 8));
          }
          if (url.includes("rtu.york.ca/gtfsrealtime/ServiceAlerts")) {
            return binaryResponse(buildYrtAlertsBinaryFixture(nowSec - 6));
          }
          return textResponse("Unexpected URL", 500);
        }),
      );

      const res = await app.request(
        postJson("/api/compare", {
          origin: GTA_TEST_PLACES.finchStation,
          destination: GTA_TEST_PLACES.vaughanMetro,
        }),
        undefined,
        LIVE_ENV,
      );

      expect(res.status).toBe(200);
      const data = (await res.json()) as CompareResponse;
      expect(
        data.alerts.some(
          (a) =>
            a.id === "yrt-alert-viva-blue-delay" &&
            a.agency === "VIVA" &&
            a.affectedRoutes.includes("601"),
        ),
      ).toBe(true);
      const transit = data.estimates.find((e) => e.mode === "transit");
      expect(transit?.activeAlerts?.some((a) => a.id === "yrt-alert-viva-blue-delay")).toBe(true);
      expect(data.attributions.some((a) => a.provider === "YRT / VIVA")).toBe(true);
      expect(data.attributions.some((a) => a.provider === "Google Maps")).toBe(true);
    });

    it("emits Permissions-Policy on API routes and strict CSP + Permissions-Policy on Worker-served HTML assets", async () => {
      const apiRes = await app.request(
        new Request("https://local.test/api/health"),
        undefined,
        DEMO_ENV,
      );
      expect(apiRes.status).toBe(200);
      expect(apiRes.headers.get("permissions-policy")).toBe(
        "geolocation=(self), camera=(), microphone=()",
      );

      const htmlRes = await app.request(new Request("https://local.test/"), undefined, {
        ...DEMO_ENV,
        ASSETS: {
          fetch: async () =>
            new Response("<!doctype html><html><body>OK</body></html>", {
              status: 200,
              headers: { "content-type": "text/html; charset=utf-8" },
            }),
        },
      });
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get("permissions-policy")).toBe(
        "geolocation=(self), camera=(), microphone=()",
      );
      const csp = htmlRes.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("manifest-src 'self'");
      expect(csp).not.toContain("'unsafe-eval'");
    });
  });

  describe("10-Scenario Fault Injection & Graceful Degradation (FR-07, NFR-02)", () => {
    it("falls back to Haversine walk estimate when Google Walk fails while Transit/Drive succeed", async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url.includes("gtfsrt.ttc.ca/alerts")) {
            return textResponse(buildTtcAlertsTextFixture(nowSec));
          }
          if (url.includes("gtfsrt.ttc.ca/trips/subway")) {
            return textResponse(buildTtcSubwayTextFixture(nowSec));
          }
          const body = JSON.parse(String(init?.body ?? "{}")) as { travelMode?: string };
          if (body.travelMode === "WALK") {
            return jsonResponse(GOOGLE_ERROR_500_FIXTURE, 500);
          }
          if (body.travelMode === "TRANSIT") {
            return jsonResponse(GOOGLE_ROUTES_TRANSIT_FIXTURE);
          }
          return jsonResponse(GOOGLE_ROUTES_DRIVE_FIXTURE);
        }),
      );

      const res = await app.request(
        postJson("/api/compare", {
          origin: GTA_TEST_PLACES.unionStation,
          destination: GTA_TEST_PLACES.eatonCentre,
        }),
        undefined,
        LIVE_ENV,
      );
      expect(res.status).toBe(200);
      const data = (await res.json()) as CompareResponse;
      const walk = data.estimates.find((e) => e.mode === "walk");
      expect(walk?.status).toBe("available");
      expect(walk?.freshness.source).toBe("haversine_fallback");
      expect(walk?.freshness.status).toBe("estimated");
      expect(data.degradedNotices.some((n) => /approximate walking/i.test(n))).toBe(true);
    });

    it("sheds Google Drive 429 from TRAFFIC_AWARE to TRAFFIC_UNAWARE (Essentials) cleanly", async () => {
      const seenDrivePreferences: string[] = [];
      const nowSec = Math.floor(Date.now() / 1000);

      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url.includes("gtfsrt.ttc.ca/alerts")) {
            return textResponse(buildTtcAlertsTextFixture(nowSec));
          }
          if (url.includes("gtfsrt.ttc.ca/trips/subway")) {
            return textResponse(buildTtcSubwayTextFixture(nowSec));
          }
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            travelMode?: string;
            routingPreference?: string;
          };
          if (body.travelMode === "WALK") {
            return jsonResponse(GOOGLE_ROUTES_WALK_FIXTURE);
          }
          if (body.travelMode === "TRANSIT") {
            return jsonResponse(GOOGLE_ROUTES_TRANSIT_FIXTURE);
          }
          seenDrivePreferences.push(body.routingPreference ?? "NONE");
          if (body.routingPreference === "TRAFFIC_AWARE") {
            return jsonResponse(GOOGLE_ERROR_429_FIXTURE, 429);
          }
          return jsonResponse(GOOGLE_ROUTES_DRIVE_FIXTURE, 200);
        }),
      );

      const res = await app.request(
        postJson("/api/compare", {
          origin: GTA_TEST_PLACES.unionStation,
          destination: GTA_TEST_PLACES.eatonCentre,
        }),
        undefined,
        LIVE_ENV,
      );
      expect(res.status).toBe(200);
      expect(seenDrivePreferences).toEqual(["TRAFFIC_AWARE", "TRAFFIC_UNAWARE"]);

      const data = (await res.json()) as CompareResponse;
      const drive = data.estimates.find((e) => e.mode === "drive");
      expect(drive?.status).toBe("available");
      expect(drive?.freshness.degradedReason).toBe("QUOTA_SHED_TRAFFIC");
      expect(data.degradedNotices.some((n) => /without live traffic/i.test(n))).toBe(true);
    });

    it("handles overnight empty transit routes with explicit NO_SERVICE (never legacy 999999)", async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url =
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url.includes("gtfsrt.ttc.ca")) {
            return textResponse(buildTtcEmptyFlapFixture(nowSec));
          }
          const body = JSON.parse(String(init?.body ?? "{}")) as { travelMode?: string };
          if (body.travelMode === "WALK") {
            return jsonResponse(GOOGLE_ROUTES_WALK_FIXTURE);
          }
          if (body.travelMode === "TRANSIT") {
            return jsonResponse(GOOGLE_ROUTES_EMPTY_FIXTURE);
          }
          return jsonResponse(GOOGLE_ROUTES_DRIVE_FIXTURE);
        }),
      );

      const res = await app.request(
        postJson("/api/compare", {
          origin: GTA_TEST_PLACES.unionStation,
          destination: GTA_TEST_PLACES.eatonCentre,
        }),
        undefined,
        LIVE_ENV,
      );
      expect(res.status).toBe(200);
      const rawText = await res.text();
      expect(rawText).not.toContain("999999");

      const data = JSON.parse(rawText) as CompareResponse;
      const transit = data.estimates.find((e) => e.mode === "transit");
      expect(transit?.status).toBe("unavailable");
      expect(transit?.freshness.degradedReason).toBe("NO_SERVICE");
      expect(data.recommendation.recommendedMode).toBe("walk");
    });

    it("returns explicit HTTP 503 UPSTREAMS_UNAVAILABLE on total upstream blackout (never HTTP 200 {})", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => jsonResponse(GOOGLE_ERROR_500_FIXTURE, 503)),
      );

      const res = await app.request(
        postJson("/api/compare", {
          origin: GTA_TEST_PLACES.unionStation,
          destination: GTA_TEST_PLACES.eatonCentre,
        }),
        undefined,
        LIVE_ENV,
      );
      expect(res.status).toBe(503);
      expect(Number(res.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);

      const err = (await res.json()) as ApiError;
      expect(err.code).toBe("UPSTREAMS_UNAVAILABLE");
      expect(err.retryable).toBe(true);
      expect(err.requestId).toBeTruthy();
    });
  });

  describe("Zero Secret & Zero Raw GPS Leakage (SEC-02, SEC-03, SEC-05)", () => {
    it("redacts ?key=, API keys, and Authorization headers cleanly", () => {
      const safeUrl = redactUrl(
        "https://api.openmetrolinx.com/OpenDataAPI/api/V1/Stop/NextService/UN?key=METRO_SECRET_123&foo=bar",
      );
      expect(safeUrl).not.toContain("METRO_SECRET_123");
      expect(safeUrl).toContain("key=REDACTED");
      expect(safeUrl).toContain("foo=bar");

      const safeErr = redactSensitiveText(
        `Request failed: X-Goog-Api-Key: ${TEST_LIVE_KEY} https://example.com?key=abc999`,
        [TEST_LIVE_KEY],
      );
      expect(safeErr).not.toContain(TEST_LIVE_KEY);
      expect(safeErr).not.toContain("abc999");
    });

    it("never emits API keys or raw user GPS coordinates into structured logs or error responses", async () => {
      const logEntries: string[] = [];
      vi.spyOn(console, "info").mockImplementation((...args: unknown[]) => {
        logEntries.push(args.map(String).join(" "));
      });
      vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
        logEntries.push(args.map(String).join(" "));
      });

      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          throw new Error(
            `Upstream failure with key=${TEST_LIVE_KEY} bearer=${TEST_JEV_KEY} at 43.6453,-79.3806`,
          );
        }),
      );

      const res = await app.request(
        postJson("/api/compare", {
          origin: GTA_TEST_PLACES.unionStation,
          destination: GTA_TEST_PLACES.eatonCentre,
        }),
        undefined,
        {
          ...LIVE_ENV,
          TYPESAFE_API_KEY: TEST_JEV_KEY,
        },
      );
      expect(res.status).toBe(503);
      const responseText = await res.text();
      const combinedLogs = logEntries.join("\n");

      expect(responseText).not.toContain(TEST_LIVE_KEY);
      expect(responseText).not.toContain(TEST_JEV_KEY);
      expect(responseText).not.toContain("43.6453");
      expect(responseText).not.toContain("-79.3806");

      expect(combinedLogs).not.toContain(TEST_LIVE_KEY);
      expect(combinedLogs).not.toContain(TEST_JEV_KEY);
      expect(combinedLogs).not.toContain("43.6453");
      expect(combinedLogs).not.toContain("-79.3806");
      expect(logEntries.length).toBeGreaterThan(0);
    });
  });
});
