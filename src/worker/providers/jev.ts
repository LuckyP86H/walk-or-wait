import { z } from "zod";
import type { AlertJudgment, TransitAlertSummary } from "../../shared/types.ts";

const answer = z.object({
  answers: z.object({
    disruption: z.object({ type: z.literal("noul"), noul: z.number().min(0).max(1) }),
  }),
});

export async function assessDisruption(
  alerts: readonly TransitAlertSummary[],
  key: string | undefined,
  fetchImpl: typeof fetch,
): Promise<AlertJudgment> {
  if (!key?.trim()) return { status: "off" };
  if (!alerts.length) return { status: "no_alert" };
  try {
    const response = await fetchImpl("https://api.typesafe.ai/v1/systemone", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(400),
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
    if (!response.ok) return { status: "unavailable" };
    const result = answer.safeParse(await response.json());
    return result.success
      ? { status: "assessed", probability: result.data.answers.disruption.noul }
      : { status: "unavailable" };
  } catch {
    return { status: "unavailable" };
  }
}
