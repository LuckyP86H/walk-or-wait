import { describe, expect, it } from "vitest";
import { estimateFallbackWalkMinutes, scoreAndRecommend } from "../../src/shared/decision.ts";
import { compareRequestSchema } from "../../src/shared/schemas.ts";
import type { ModeEstimate } from "../../src/shared/types.ts";

const NOW = "2026-12-31T13:30:00.000Z";

function makeEstimate(partial: Partial<ModeEstimate> & Pick<ModeEstimate, "mode">): ModeEstimate {
  return {
    status: "available",
    doorToDoorMinutes: 15,
    distanceMeters: 1200,
    freshness: {
      status: "live",
      source: "google_routes",
      observedAt: NOW,
      ageSec: 5,
    },
    legs: [],
    ...partial,
  };
}

describe("Shared deterministic decision engine (Wave A smoke & invariants)", () => {
  it("picks transit on a short live TTC win (G-01)", () => {
    const result = scoreAndRecommend([
      makeEstimate({ mode: "walk", doorToDoorMinutes: 15 }),
      makeEstimate({ mode: "transit", doorToDoorMinutes: 11, transferCount: 0 }),
      makeEstimate({ mode: "drive", doorToDoorMinutes: 23, parkingBufferMinutes: 7 }),
    ]);

    expect(result.recommendedMode).toBe("transit");
    expect(result.closeCall).toBe(false);
    expect(result.confidence).toBe("clear");
    expect(JSON.stringify(result)).not.toMatch(/\b999999\b|\bNaN\b/);
  });

  it("picks walk when transit is bunched and slower (G-02)", () => {
    const result = scoreAndRecommend([
      makeEstimate({ mode: "walk", doorToDoorMinutes: 15 }),
      makeEstimate({ mode: "transit", doorToDoorMinutes: 24, bunched: true }),
      makeEstimate({ mode: "drive", doorToDoorMinutes: 22, parkingBufferMinutes: 5 }),
    ]);

    expect(result.recommendedMode).toBe("walk");
    expect(result.rationale.toLowerCase()).toContain("saves");
  });

  it("surfaces a close call honestly when top modes are within 3 effective minutes", () => {
    const result = scoreAndRecommend([
      makeEstimate({ mode: "walk", doorToDoorMinutes: 14 }),
      makeEstimate({ mode: "transit", doorToDoorMinutes: 15, transferCount: 0 }),
      makeEstimate({ mode: "drive", doorToDoorMinutes: 23, parkingBufferMinutes: 5 }),
    ]);

    expect(result.recommendedMode).toBe("walk");
    expect(result.closeCall).toBe(true);
    expect(result.confidence).toBe("close_call");
  });

  it("is 100% deterministic across 100 repeated runs and satisfies monotonicity", () => {
    const estimates: ModeEstimate[] = [
      makeEstimate({ mode: "walk", doorToDoorMinutes: 14 }),
      makeEstimate({ mode: "transit", doorToDoorMinutes: 16, waitMinutes: 4 }),
      makeEstimate({ mode: "drive", doorToDoorMinutes: 20, parkingBufferMinutes: 5 }),
    ];

    const baseline = JSON.stringify(scoreAndRecommend(estimates));
    for (let i = 0; i < 100; i += 1) {
      expect(JSON.stringify(scoreAndRecommend(estimates))).toBe(baseline);
    }

    const baseResult = scoreAndRecommend(estimates);
    const delayed = estimates.map((e) =>
      e.mode === "transit"
        ? { ...e, doorToDoorMinutes: (e.doorToDoorMinutes ?? 0) + 15, waitMinutes: 19 }
        : e,
    );
    const delayedResult = scoreAndRecommend(delayed);

    const baseTransitScore =
      baseResult.scores.find((s) => s.mode === "transit")?.effectiveMinutes ?? 0;
    const delayedTransitScore =
      delayedResult.scores.find((s) => s.mode === "transit")?.effectiveMinutes ?? 0;

    expect(delayedTransitScore).toBeGreaterThanOrEqual(baseTransitScore + 15);
    expect(delayedResult.recommendedMode).toBe("walk");
  });

  it("validates GTA bounds and computes conservative Haversine walk fallback", () => {
    const valid = compareRequestSchema.safeParse({
      origin: { label: "Union Station", coords: { lat: 43.6453, lng: -79.3806 } },
      destination: { label: "CF Toronto Eaton Centre", coords: { lat: 43.6544, lng: -79.3807 } },
    });
    expect(valid.success).toBe(true);

    const outsideGta = compareRequestSchema.safeParse({
      origin: { label: "Montreal", coords: { lat: 45.5017, lng: -73.5673 } },
      destination: { label: "Union Station", coords: { lat: 43.6453, lng: -79.3806 } },
    });
    expect(outsideGta.success).toBe(false);

    const fallback = estimateFallbackWalkMinutes(
      { lat: 43.6453, lng: -79.3806 },
      { lat: 43.6544, lng: -79.3807 },
    );
    expect(fallback.distanceMeters).toBeGreaterThan(1000);
    expect(fallback.minutes).toBeGreaterThanOrEqual(12);
  });
});
