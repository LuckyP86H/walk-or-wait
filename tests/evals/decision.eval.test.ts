import { describe, expect, it } from "vitest";
import {
  DEFAULT_SCORING_OPTIONS,
  estimateFallbackWalkMinutes,
  haversineDistanceMeters,
  scoreAndRecommend,
} from "../../src/shared/decision.ts";
import {
  autocompleteRequestSchema,
  compareRequestSchema,
  formatZodApiError,
  resolvePlaceRequestSchema,
} from "../../src/shared/schemas.ts";
import type { ModeEstimate, TransitAlertSummary, TravelMode } from "../../src/shared/types.ts";
import { GOLDEN_SCENARIOS } from "./golden-scenarios.ts";

const NOW = "2026-12-31T13:30:00.000Z";

function makeCleanLiveEstimate(mode: TravelMode, minutes: number): ModeEstimate {
  return {
    mode,
    status: "available",
    doorToDoorMinutes: minutes,
    distanceMeters: Math.round(minutes * 80),
    freshness: {
      status: "live",
      source: "google_routes",
      observedAt: NOW,
      ageSec: 5,
    },
    legs: [],
    ...(mode === "drive" ? { parkingBufferMinutes: 0 } : {}),
  };
}

describe("Walk-or-Wait Golden Commute Scenarios (28 GTA cases)", () => {
  it("contains at least 25 diverse scenarios covering all GTA categories", () => {
    expect(GOLDEN_SCENARIOS.length).toBeGreaterThanOrEqual(25);
    const categories = new Set(GOLDEN_SCENARIOS.map((s) => s.category));
    expect(categories.size).toBeGreaterThanOrEqual(5);
  });

  for (const scenario of GOLDEN_SCENARIOS) {
    it(`${scenario.id}: ${scenario.name}`, () => {
      const result = scoreAndRecommend(scenario.estimates, scenario.options);

      expect(result.recommendedMode).toBe(scenario.expectedWinner);
      if (result.recommendedMode !== null) {
        expect(scenario.forbiddenWinners).not.toContain(result.recommendedMode);
      }
      if (scenario.expectedCloseCall !== undefined) {
        expect(result.closeCall).toBe(scenario.expectedCloseCall);
      }
      if (scenario.expectedDegradedData !== undefined) {
        expect(result.degradedData).toBe(scenario.expectedDegradedData);
      }
      if (scenario.expectedConfidence !== undefined) {
        expect(result.confidence).toBe(scenario.expectedConfidence);
      }
    });
  }
});

describe("Decision Engine Hard Property Invariants (FR-04, NFR-03)", () => {
  it("ranks by entered costs and weather without changing arrival times", () => {
    const estimates = [makeCleanLiveEstimate("walk", 20), makeCleanLiveEstimate("drive", 16)];
    const preference = { driveCostCad: 8, transitCostCad: 0, minutesPerDollar: 1 };
    expect(scoreAndRecommend(estimates, preference).recommendedMode).toBe("walk");
    const result = scoreAndRecommend(estimates, { ...preference, weatherWalkingWeight: 1 });
    expect(result.recommendedMode).toBe("drive");
    expect(result.headline).toContain("16 min");
    expect(result.scores.map((s) => s.rawMinutes)).toEqual([20, 16]);
  });
  it("Reproducibility: 100 repeated runs per golden scenario yield byte-identical output", () => {
    for (const scenario of GOLDEN_SCENARIOS) {
      const baseline = JSON.stringify(scoreAndRecommend(scenario.estimates, scenario.options));
      for (let i = 0; i < 100; i += 1) {
        expect(JSON.stringify(scoreAndRecommend(scenario.estimates, scenario.options))).toBe(
          baseline,
        );
      }
    }
  });

  it("Dominance: a strictly faster, unpenalized live option is never beaten by a slower penalized option", () => {
    const fastMinutes = [5, 10, 15, 20];
    const modes: TravelMode[] = ["walk", "transit", "drive"];

    for (const fastMode of modes) {
      for (const mins of fastMinutes) {
        const estimates: ModeEstimate[] = modes.map((mode) => {
          if (mode === fastMode) {
            return makeCleanLiveEstimate(mode, mins);
          }
          return {
            ...makeCleanLiveEstimate(mode, mins + 12),
            ...(mode === "transit" ? { bunched: true, transferCount: 1 } : {}),
            ...(mode === "drive" ? { parkingBufferMinutes: 6 } : {}),
          };
        });

        const result = scoreAndRecommend(estimates);
        expect(result.recommendedMode).toBe(fastMode);
        expect(result.closeCall).toBe(false);
      }
    }
  });

  it("Monotonicity (duration): adding +15 min to any mode never lowers its effectiveMinutes or improves its rank", () => {
    for (const scenario of GOLDEN_SCENARIOS) {
      const base = scoreAndRecommend(scenario.estimates, scenario.options);
      for (const targetMode of ["walk", "transit", "drive"] as const) {
        const baseScore = base.scores.find((s) => s.mode === targetMode);
        if (!baseScore?.available || baseScore.effectiveMinutes === null) {
          continue;
        }

        const delayedEstimates = scenario.estimates.map((estimate) =>
          estimate.mode === targetMode && estimate.doorToDoorMinutes !== null
            ? { ...estimate, doorToDoorMinutes: estimate.doorToDoorMinutes + 15 }
            : estimate,
        );
        const delayed = scoreAndRecommend(delayedEstimates, scenario.options);
        const delayedScore = delayed.scores.find((s) => s.mode === targetMode);

        expect(delayedScore?.effectiveMinutes).toBeGreaterThanOrEqual(
          baseScore.effectiveMinutes + 15,
        );
        if (base.recommendedMode !== targetMode) {
          expect(delayed.recommendedMode).not.toBe(targetMode);
        }
      }
    }
  });

  it("Monotonicity (alerts & bunching): adding a major or severe alert never improves transit score", () => {
    const baseEstimates: ModeEstimate[] = [
      makeCleanLiveEstimate("walk", 20),
      makeCleanLiveEstimate("transit", 14),
      { ...makeCleanLiveEstimate("drive", 21), parkingBufferMinutes: 5 },
    ];

    const majorAlert: TransitAlertSummary = {
      id: "a-major",
      agency: "TTC",
      severity: "major",
      headline: "Significant delays on route 504.",
      affectedRoutes: ["504"],
      observedAt: NOW,
    };
    const severeAlert: TransitAlertSummary = {
      id: "a-severe",
      agency: "TTC",
      severity: "severe",
      headline: "No subway service; shuttle buses running.",
      affectedRoutes: ["1"],
      observedAt: NOW,
    };

    const clean = scoreAndRecommend(baseEstimates);
    const withMajor = scoreAndRecommend(
      baseEstimates.map((e) => (e.mode === "transit" ? { ...e, activeAlerts: [majorAlert] } : e)),
    );
    const withSevere = scoreAndRecommend(
      baseEstimates.map((e) => (e.mode === "transit" ? { ...e, activeAlerts: [severeAlert] } : e)),
    );

    const cleanScore = clean.scores.find((s) => s.mode === "transit")?.effectiveMinutes ?? 0;
    const majorScore = withMajor.scores.find((s) => s.mode === "transit")?.effectiveMinutes ?? 0;
    const severeScore = withSevere.scores.find((s) => s.mode === "transit")?.effectiveMinutes ?? 0;

    expect(majorScore).toBe(cleanScore + DEFAULT_SCORING_OPTIONS.majorAlertPenaltyMinutes);
    expect(severeScore).toBe(cleanScore + DEFAULT_SCORING_OPTIONS.severeAlertPenaltyMinutes);
    expect(severeScore).toBeGreaterThan(majorScore);
    expect(withSevere.recommendedMode).toBe("walk");
  });

  it("Plain-language safety: zero math jargon, NaN, Infinity, or legacy 999999 sentinel in user copy", () => {
    const forbiddenPattern =
      /\b999999\b|\bNaN\b|\bInfinity\b|undefined|\[object Object\]|binomial|effectiveMinutes|score\s*=|penalty_code/i;

    for (const scenario of GOLDEN_SCENARIOS) {
      const result = scoreAndRecommend(scenario.estimates, scenario.options);
      const userText = [
        result.headline,
        result.rationale,
        ...result.tradeOffs,
        ...result.scores.flatMap((s) => [...s.highlights, ...s.penalties.map((p) => p.reason)]),
      ].join(" | ");

      expect(userText).not.toMatch(forbiddenPattern);
      expect(result.headline.trim().length).toBeGreaterThan(5);
      expect(result.rationale.trim().length).toBeGreaterThan(10);
    }
  });

  it("Handles invalid NaN/negative durations defensively as unavailable rather than crashing", () => {
    const result = scoreAndRecommend([
      makeCleanLiveEstimate("walk", 12),
      { ...makeCleanLiveEstimate("transit", Number.NaN) },
      { ...makeCleanLiveEstimate("drive", -5) },
    ]);

    expect(result.recommendedMode).toBe("walk");
    expect(result.scores.find((s) => s.mode === "transit")?.available).toBe(false);
    expect(result.scores.find((s) => s.mode === "drive")?.available).toBe(false);
    expect(JSON.stringify(result)).not.toMatch(/\bNaN\b/);
  });
});

describe("Shared Request Schemas, GTA Bounds & Haversine Fallback", () => {
  it("accepts valid GTA compare requests and rejects out-of-GTA or identical coordinates", () => {
    const valid = compareRequestSchema.safeParse({
      origin: { label: "Union Station", coords: { lat: 43.6453, lng: -79.3806 } },
      destination: { label: "CF Toronto Eaton Centre", coords: { lat: 43.6544, lng: -79.3807 } },
      preferences: { parkingBufferMinutes: 6, includeDrive: true },
    });
    expect(valid.success).toBe(true);

    const outOfGta = compareRequestSchema.safeParse({
      origin: { label: "Montreal", coords: { lat: 45.5017, lng: -73.5673 } },
      destination: { label: "Union Station", coords: { lat: 43.6453, lng: -79.3806 } },
    });
    expect(outOfGta.success).toBe(false);
    if (!outOfGta.success) {
      expect(formatZodApiError(outOfGta.error).code).toBe("OUT_OF_SERVICE_AREA");
    }

    const identical = compareRequestSchema.safeParse({
      origin: { label: "Union Station", coords: { lat: 43.6453, lng: -79.3806 } },
      destination: { label: "Union Station", coords: { lat: 43.6453, lng: -79.3806 } },
    });
    expect(identical.success).toBe(false);
    if (!identical.success) {
      expect(formatZodApiError(identical.error).code).toBe("VALIDATION_ERROR");
    }
  });

  it("rejects departure times far outside the planning window", () => {
    const base = {
      origin: { label: "Union Station", coords: { lat: 43.6453, lng: -79.3806 } },
      destination: { label: "Eaton Centre", coords: { lat: 43.6544, lng: -79.3807 } },
    };
    expect(
      compareRequestSchema.safeParse({ ...base, departureTime: "2999-01-01T00:00:00.000Z" })
        .success,
    ).toBe(false);
    expect(
      compareRequestSchema.safeParse({
        ...base,
        departureTime: new Date(Date.now() + 3_600_000).toISOString(),
      }).success,
    ).toBe(true);
  });

  it("validates autocomplete and place resolution schemas strictly", () => {
    expect(autocompleteRequestSchema.safeParse({ query: "U" }).success).toBe(false);
    expect(autocompleteRequestSchema.safeParse({ query: "Union" }).success).toBe(true);
    expect(resolvePlaceRequestSchema.safeParse({ placeId: "" }).success).toBe(false);
    expect(resolvePlaceRequestSchema.safeParse({ placeId: "ChIJ-valid-id" }).success).toBe(true);
  });

  it("computes conservative urban detour Haversine walk fallback cleanly", () => {
    const straight = haversineDistanceMeters(
      { lat: 43.6453, lng: -79.3806 },
      { lat: 43.6544, lng: -79.3807 },
    );
    const fallback = estimateFallbackWalkMinutes(
      { lat: 43.6453, lng: -79.3806 },
      { lat: 43.6544, lng: -79.3807 },
    );

    expect(straight).toBeGreaterThan(950);
    expect(straight).toBeLessThan(1100);
    expect(fallback.distanceMeters).toBeGreaterThan(straight);
    expect(fallback.minutes).toBeGreaterThanOrEqual(15);
  });
});
