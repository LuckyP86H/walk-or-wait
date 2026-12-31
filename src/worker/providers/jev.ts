import { z } from "zod";
import type { AlertJudgment, TransitAlertSummary } from "../../shared/types.ts";

const answer = z.object({
  answers: z.object({
    disruption: z.object({ type: z.literal("noul"), noul: z.number().min(0).max(1) }),
  }),
});

export type JevFailure =
  | { reason: "http_error"; httpStatus: number }
  | { reason: "timeout" | "network_error" | "invalid_json" | "invalid_answer" };

const JEV_TIMEOUT_MS = 1_200;

export async function assessDisruption(
  alerts: readonly TransitAlertSummary[],
  key: string | undefined,
  fetchImpl: typeof fetch,
  onFailure: (failure: JevFailure) => void,
): Promise<AlertJudgment> {
  if (!key?.trim()) return { status: "off" };
  if (!alerts.length) return { status: "no_alert" };
  const signal = AbortSignal.timeout(JEV_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetchImpl("https://api.typesafe.ai/v1/systemone", {
      method: "POST",
      redirect: "manual", // workerd does not support "error"; reject 3xx below without forwarding credentials.
      signal,
      headers: { Authorization: `Bearer ${key.trim()}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "jev-latest",
        state: { publicAlerts: alerts.slice(0, 8).map((a) => a.headline.slice(0, 300)) },
        questions: {
          disruption: {
            type: "noul",
            instructions:
              "Do these public transit notices report a service interruption or significant delay, rather than routine information?",
          },
        },
      }),
    });
  } catch (error) {
    return unavailable({
      reason:
        signal.aborted || (error instanceof Error && error.name === "TimeoutError")
          ? "timeout"
          : "network_error",
    });
  }
  if (!response.ok) {
    return unavailable({ reason: "http_error", httpStatus: response.status });
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return unavailable({ reason: signal.aborted ? "timeout" : "invalid_json" });
  }
  const result = answer.safeParse(payload);
  return result.success
    ? { status: "assessed", probability: result.data.answers.disruption.noul }
    : unavailable({ reason: "invalid_answer" });

  function unavailable(failure: JevFailure): AlertJudgment {
    onFailure(failure);
    return { status: "unavailable" };
  }
}
