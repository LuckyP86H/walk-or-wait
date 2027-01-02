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
import {
  feedTimestampIso,
  plausibleFeedTimestampSec,
  readTextCapped,
} from "../../src/worker/providers/feed-utils.ts";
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

describe("Walk-or-Wait Golden Commute Scenarios (32 GTA cases)", () => {
  it("contains at least 25 diverse scenarios covering all GTA categories", () => {
    expect(GOLDEN_SCENARIOS.length).toBeGreaterThanOrEqual(25);
    const categories = new Set(GOLDEN_SCENARIOS.map((s) => s.category));
    expect(categories.size).toBeGreaterThanOrEqual(5);
  });

  for (const scenario of GOLDEN_SCENARIOS) {
    it(`${scenario.id}: ${scenario.name}`, () => {
      const result = scoreAndRecommend(
        scenario.estimates,
        scenario.options,
        scenario.alertJudgment,
      );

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
      if (scenario.expectedDataBasis !== undefined) {
        expect(result.dataBasis).toBe(scenario.expectedDataBasis);
      }
      if (scenario.minLimitationsCount !== undefined) {
        expect(result.limitations.length).toBeGreaterThanOrEqual(scenario.minLimitationsCount);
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

describe("Trustworthiness, Uncertainty Ranges & Confidence Calibration", () => {
  it("Uncertainty bounds invariant: minMinutes <= rawMinutes <= maxMinutes for every available mode across all golden scenarios", () => {
    for (const scenario of GOLDEN_SCENARIOS) {
      const result = scoreAndRecommend(
        scenario.estimates,
        scenario.options,
        scenario.alertJudgment,
      );
      expect(result.limitations.length).toBeLessThanOrEqual(3);

      for (const score of result.scores) {
        if (!score.available || score.rawMinutes === null) {
          expect(score.minMinutes).toBeUndefined();
          expect(score.maxMinutes).toBeUndefined();
          continue;
        }
        expect(typeof score.minMinutes).toBe("number");
        expect(typeof score.maxMinutes).toBe("number");
        expect(score.minMinutes).toBeLessThanOrEqual(score.rawMinutes);
        expect(score.rawMinutes).toBeLessThanOrEqual(score.maxMinutes ?? -1);
      }
    }
  });

  it("Clean live walk & direct unpenalized live transit keep exact tight bounds (min === raw === max)", () => {
    const result = scoreAndRecommend([
      makeCleanLiveEstimate("walk", 18),
      { ...makeCleanLiveEstimate("transit", 10), transferCount: 0 },
    ]);

    expect(result.confidence).toBe("clear");
    expect(result.dataBasis).toBe("live");
    for (const score of result.scores) {
      expect(score.minMinutes).toBe(score.rawMinutes);
      expect(score.maxMinutes).toBe(score.rawMinutes);
    }
  });

  it("Clamps caller-provided minMinutes/maxMinutes defensively to min <= raw <= max", () => {
    const result = scoreAndRecommend([
      { ...makeCleanLiveEstimate("walk", 15), minMinutes: 25, maxMinutes: 10 },
      { ...makeCleanLiveEstimate("transit", 22), minMinutes: 19, maxMinutes: 30 },
    ]);
    const walkScore = result.scores.find((s) => s.mode === "walk");
    expect(walkScore?.minMinutes).toBeLessThanOrEqual(15);
    expect(walkScore?.maxMinutes).toBeGreaterThanOrEqual(15);
  });

  it("Overlapping [minMinutes, maxMinutes] ranges NEVER return confidence: 'clear' and note the overlap", () => {
    const result = scoreAndRecommend([
      { ...makeCleanLiveEstimate("walk", 20), minMinutes: 18, maxMinutes: 24 },
      { ...makeCleanLiveEstimate("transit", 25), minMinutes: 22, maxMinutes: 30 },
    ]);

    expect(result.recommendedMode).toBe("walk");
    expect(result.closeCall).toBe(false);
    expect(result.confidence).toBe("close_call");
    expect(result.confidence).not.toBe("clear");
    expect(result.limitations.some((line) => /overlap/i.test(line))).toBe(true);
  });

  it("Simulated, scheduled, stale, and estimated winners NEVER claim confidence: 'clear' and always explain limitations", () => {
    const cases: Array<{ label: string; estimate: ModeEstimate; basis: string }> = [
      {
        label: "simulated demo fixture",
        basis: "simulated",
        estimate: {
          ...makeCleanLiveEstimate("walk", 12),
          freshness: {
            status: "live",
            source: "demo_fixture",
            observedAt: NOW,
            ageSec: 0,
            degradedReason: "DEMO_MODE",
          },
        },
      },
      {
        label: "scheduled transit (SUBWAY_NO_LIVE)",
        basis: "estimated",
        estimate: {
          ...makeCleanLiveEstimate("transit", 12),
          freshness: {
            status: "scheduled",
            source: "google_routes",
            observedAt: NOW,
            ageSec: 0,
            degradedReason: "SUBWAY_NO_LIVE",
          },
        },
      },
      {
        label: "stale transit (FEED_FLAP_LKG)",
        basis: "estimated",
        estimate: {
          ...makeCleanLiveEstimate("transit", 12),
          freshness: {
            status: "stale",
            source: "ttc_gtfsrt",
            observedAt: NOW,
            ageSec: 180,
            degradedReason: "FEED_FLAP_LKG",
          },
        },
      },
      {
        label: "estimated Haversine walk",
        basis: "estimated",
        estimate: {
          ...makeCleanLiveEstimate("walk", 14),
          freshness: {
            status: "estimated",
            source: "haversine_fallback",
            observedAt: NOW,
            ageSec: 0,
            degradedReason: "UPSTREAM_5XX",
          },
        },
      },
    ];

    for (const testCase of cases) {
      const result = scoreAndRecommend([testCase.estimate]);
      expect(result.confidence, testCase.label).not.toBe("clear");
      expect(result.dataBasis, testCase.label).toBe(testCase.basis);
      expect(result.limitations.length, testCase.label).toBeGreaterThanOrEqual(1);
      const score = result.scores[0];
      expect(score?.maxMinutes, testCase.label).toBeGreaterThan(score?.minMinutes ?? 999);
    }
  });

  it("Crisp copy discipline: scannable headlines and single-sentence rationales (<= 140 chars)", () => {
    for (const scenario of GOLDEN_SCENARIOS) {
      const result = scoreAndRecommend(
        scenario.estimates,
        scenario.options,
        scenario.alertJudgment,
      );
      expect(result.headline.length, scenario.id).toBeLessThanOrEqual(42);
      expect(result.rationale.length, scenario.id).toBeLessThanOrEqual(140);
      if (result.recommendedMode !== null) {
        expect(result.rationale.split(/\.\s+/).length, `${scenario.id}: single sentence`).toBe(1);
      }
    }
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

describe("Improvement-pass calibration disclosures", () => {
  it("keeps min <= raw <= max for sub-minute estimates", () => {
    const est = makeCleanLiveEstimate("walk", 0.4);
    est.freshness = {
      status: "estimated",
      source: "haversine_fallback",
      observedAt: NOW,
      ageSec: 0,
    };
    const score = scoreAndRecommend([est]).scores[0];
    expect(score?.minMinutes).toBeLessThanOrEqual(0.4);
    expect(score?.maxMinutes).toBeGreaterThanOrEqual(0.4);
  });

  it("discloses mixed simulated data and assessed high-probability alerts", () => {
    const sim = makeCleanLiveEstimate("walk", 10);
    sim.freshness = {
      status: "live",
      source: "demo_fixture",
      observedAt: NOW,
      ageSec: 0,
      degradedReason: "DEMO_MODE",
    };
    const mixed = scoreAndRecommend([sim, makeCleanLiveEstimate("drive", 30)]);
    expect(mixed.dataBasis).toBe("mixed");
    expect(mixed.limitations.join(" ")).toContain("sample GTA times");

    const assessed = scoreAndRecommend(
      [makeCleanLiveEstimate("transit", 10), makeCleanLiveEstimate("walk", 30)],
      undefined,
      { status: "assessed", probability: 0.9 },
    );
    expect(assessed.dataBasis).not.toBe("live");
    expect(assessed.confidence).not.toBe("clear");
    expect(assessed.limitations.join(" ")).toContain("very likely");
  });

  it("rejects poisoned feed timestamps and caps feed bodies", async () => {
    const nowSec = 1_800_000_000;
    expect(plausibleFeedTimestampSec(nowSec + 10_000_000, nowSec)).toBeNull();
    expect(plausibleFeedTimestampSec(9_999_999_999_999, nowSec)).toBeNull();
    expect(plausibleFeedTimestampSec(nowSec - 30, nowSec)).toBe(nowSec - 30);
    expect(() => feedTimestampIso(9_999_999_999_999, nowSec)).not.toThrow();
    const big = new Response("x".repeat(5000));
    expect(await readTextCapped(big, 1000)).toBeNull();
    const small = new Response("ok");
    expect(await readTextCapped(small, 1000)).toBe("ok");
  });
});
