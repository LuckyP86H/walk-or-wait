import { redactUrl } from "../src/worker/env.ts";
import { fetchTtcAlerts, resetTtcAlertsCache } from "../src/worker/providers/ttc-alerts.ts";
import { fetchTtcSubway, resetTtcSubwayCache } from "../src/worker/providers/ttc-subway.ts";
import { fetchYrtAlerts, resetYrtAlertsCache } from "../src/worker/providers/yrt-alerts.ts";

interface CanaryCheckResult {
  name: string;
  ok: boolean;
  latencyMs: number;
  details: Record<string, unknown>;
  error?: string;
}

const ENDPOINT_TIMEOUT_MS = 5_000;

async function checkTtcAlerts(): Promise<CanaryCheckResult> {
  resetTtcAlertsCache();
  const startedAt = performance.now();
  const result = await fetchTtcAlerts({ bypassFreshCache: true });
  const latencyMs = Math.round(performance.now() - startedAt);

  if (!result.ok) {
    return {
      name: "ttc_alerts",
      ok: false,
      latencyMs,
      details: { code: result.code },
      error: result.message,
    };
  }

  return {
    name: "ttc_alerts",
    ok: result.freshness.status !== "unavailable" && result.freshness.ageSec <= 300,
    latencyMs,
    details: {
      alertsCount: result.data.length,
      freshness: result.freshness.status,
      ageSec: result.freshness.ageSec,
    },
  };
}

async function checkTtcSubway(): Promise<CanaryCheckResult> {
  resetTtcSubwayCache();
  const startedAt = performance.now();
  let result = await fetchTtcSubway({ bypassFreshCache: true });
  let retriedEmptyFlap = false;

  // TTC /trips/subway intermittently emits 0-entity flaps; retry once after 1.5s to verify live recovery.
  if (result.ok && result.data.tripCount === 0) {
    retriedEmptyFlap = true;
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    result = await fetchTtcSubway({ bypassFreshCache: true });
  }

  const latencyMs = Math.round(performance.now() - startedAt);

  if (!result.ok) {
    return {
      name: "ttc_subway",
      ok: false,
      latencyMs,
      details: { code: result.code, retriedEmptyFlap },
      error: result.message,
    };
  }

  return {
    name: "ttc_subway",
    ok:
      result.data.tripCount > 0 &&
      result.freshness.status !== "unavailable" &&
      result.freshness.ageSec <= 300,
    latencyMs,
    details: {
      activeLines: result.data.activeLines,
      tripCount: result.data.tripCount,
      lineTripCounts: result.data.lineTripCounts,
      omittedLines: result.data.omittedLines,
      freshness: result.freshness.status,
      ageSec: result.freshness.ageSec,
      retriedEmptyFlap,
      note: result.data.limitationNote,
    },
  };
}

async function checkYrtAlerts(): Promise<CanaryCheckResult> {
  resetYrtAlertsCache();
  const startedAt = performance.now();
  const result = await fetchYrtAlerts({ bypassFreshCache: true });
  const latencyMs = Math.round(performance.now() - startedAt);

  if (!result.ok) {
    return {
      name: "yrt_viva_alerts",
      ok: false,
      latencyMs,
      details: { code: result.code },
      error: result.message,
    };
  }

  return {
    name: "yrt_viva_alerts",
    ok: result.freshness.status !== "unavailable" && result.freshness.ageSec <= 300,
    latencyMs,
    details: {
      alertsCount: result.data.length,
      freshness: result.freshness.status,
      ageSec: result.freshness.ageSec,
    },
  };
}

async function checkDeploymentEndpoint(name: string, url: string): Promise<CanaryCheckResult> {
  const safeUrl = redactUrl(url);
  const startedAt = performance.now();

  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(ENDPOINT_TIMEOUT_MS),
    });
    const latencyMs = Math.round(performance.now() - startedAt);

    if (!response.ok) {
      return {
        name,
        ok: false,
        latencyMs,
        details: { url: safeUrl, status: response.status },
        error: `Endpoint returned HTTP ${response.status}.`,
      };
    }

    const body = (await response.json()) as Record<string, unknown>;
    const okFlag = body.ok === true;
    return {
      name,
      ok: okFlag,
      latencyMs,
      details: {
        url: safeUrl,
        status: response.status,
        mode: body.mode ?? undefined,
        service: body.service ?? undefined,
      },
      ...(okFlag ? {} : { error: "Response JSON did not report ok: true." }),
    };
  } catch {
    const latencyMs = Math.round(performance.now() - startedAt);
    return {
      name,
      ok: false,
      latencyMs,
      details: { url: safeUrl },
      error: "Network error reaching deployment endpoint.",
    };
  }
}

async function main(): Promise<void> {
  const checks: CanaryCheckResult[] = await Promise.all([
    checkTtcAlerts(),
    checkTtcSubway(),
    checkYrtAlerts(),
  ]);

  const rawBaseUrl = process.env.CANARY_BASE_URL?.trim();
  if (rawBaseUrl) {
    let base: URL;
    try {
      base = new URL(rawBaseUrl);
    } catch {
      console.error(
        JSON.stringify({
          ok: false,
          checkedAt: new Date().toISOString(),
          error: "CANARY_BASE_URL is not a valid URL.",
        }),
      );
      process.exit(1);
    }

    if (
      base.protocol !== "https:" &&
      base.hostname !== "127.0.0.1" &&
      base.hostname !== "localhost"
    ) {
      console.error(JSON.stringify({ ok: false, error: "CANARY_BASE_URL must be https." }));
      process.exit(1);
    }
    const originPath = base.toString().replace(/\/+$/, "");
    const deploymentChecks = await Promise.all([
      checkDeploymentEndpoint("deployment_health", `${originPath}/api/health`),
      checkDeploymentEndpoint("deployment_transit_status", `${originPath}/api/transit/status`),
    ]);
    checks.push(...deploymentChecks);
  }

  const allOk = checks.every((check) => check.ok);
  const summary = {
    ok: allOk,
    checkedAt: new Date().toISOString(),
    checks,
    limitations: [
      "Line 5 Eglinton is not published in TTC's live subway trip feed.",
      "Surface TTC/YRT vehicle & trip protobufs remain deferred to Phase 2 background polling.",
    ],
  };

  console.log(JSON.stringify(summary, null, 2));
  if (!allOk) {
    process.exit(1);
  }
}

await main();
