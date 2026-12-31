import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { ApiError } from "../../src/shared/types.ts";

describe("Worker health & security headers (workerd)", () => {
  it("GET /api/health returns 200 OK with service metadata and security headers", async () => {
    const response = await SELF.fetch("https://local.test/api/health");
    expect(response.status).toBe(200);

    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("cache-control")).toBe("no-store");

    const body = (await response.json()) as {
      ok: boolean;
      service: string;
      mode: "demo" | "live";
      demoMode: boolean;
      environment: string;
      timestamp: string;
    };

    expect(body.ok).toBe(true);
    expect(body.service).toBe("walk-or-wait");
    expect(body.mode).toBe("demo");
    expect(body.demoMode).toBe(true);
    expect(body.environment).toBe("test");
    expect(Date.parse(body.timestamp)).not.toBeNaN();
  });

  it("unknown /api/* route returns structured 404 ApiError with no-store header", async () => {
    const response = await SELF.fetch("https://local.test/api/does-not-exist");
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");

    const error = (await response.json()) as ApiError;
    expect(error.code).toBe("VALIDATION_ERROR");
    expect(error.retryable).toBe(false);
    expect(error.requestId).toBeTruthy();
  });
});
