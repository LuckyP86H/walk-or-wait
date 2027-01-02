import { AlertTriangle, CheckCircle2, Clock, Info } from "lucide-react";
import type { CompareRecommendation, RecommendationDataBasis } from "../../shared/types.ts";
import { formatMinuteRange, MODE_LABELS } from "../scenarios.ts";

interface VerdictCardProps {
  recommendation: CompareRecommendation;
  generatedAt: string;
  demoMode: boolean;
}

const DATA_BASIS_LABELS: Record<RecommendationDataBasis, string> = {
  live: "Live data",
  mixed: "Mixed live & scheduled",
  estimated: "Estimated",
  simulated: "Simulated",
};

function formatCheckedTime(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) {
    return "Just now";
  }
  return new Date(parsed).toLocaleTimeString("en-CA", {
    timeZone: "America/Toronto",
    hour: "numeric",
    minute: "2-digit",
  });
}

function buildCompactHeadline(recommendation: CompareRecommendation): string {
  if (!recommendation.recommendedMode) {
    return recommendation.headline;
  }

  const winnerScore = recommendation.scores.find(
    (score) => score.mode === recommendation.recommendedMode,
  );
  if (
    winnerScore &&
    winnerScore.rawMinutes !== null &&
    typeof winnerScore.minMinutes === "number" &&
    typeof winnerScore.maxMinutes === "number" &&
    Math.round(winnerScore.maxMinutes) > Math.round(winnerScore.minMinutes) &&
    !recommendation.headline.includes("–") &&
    !recommendation.headline.includes("-")
  ) {
    const verb =
      recommendation.recommendedMode === "transit"
        ? "Take transit"
        : MODE_LABELS[recommendation.recommendedMode];
    const range = formatMinuteRange(
      winnerScore.rawMinutes,
      winnerScore.minMinutes,
      winnerScore.maxMinutes,
    );
    return `${verb} · ${range}`;
  }

  return recommendation.headline;
}

export function VerdictCard({ recommendation, generatedAt, demoMode }: VerdictCardProps) {
  const isDegraded = recommendation.confidence === "degraded";
  const isCloseCall = recommendation.confidence === "close_call";
  const isSimulated = demoMode || recommendation.dataBasis === "simulated";

  const badgeLabel = isSimulated
    ? isCloseCall
      ? "Close call"
      : "Sample estimate"
    : isDegraded
      ? "Limited live data"
      : isCloseCall
        ? "Close call"
        : "Recommended";

  const surfaceStyle =
    isDegraded && !isSimulated
      ? {
          backgroundColor: "var(--color-warn-bg)",
          borderColor: "var(--color-warn-border)",
          color: "var(--color-warn-ink)",
        }
      : {
          backgroundColor: "var(--color-accent-soft)",
          borderColor: "var(--color-accent)",
          color: "var(--color-ink)",
        };

  const badgeStyle =
    isDegraded && !isSimulated
      ? {
          backgroundColor: "var(--color-warn-ink)",
          color: "var(--color-warn-bg)",
        }
      : {
          backgroundColor: "var(--color-accent)",
          color: "var(--color-accent-ink)",
        };

  const metaColor =
    isDegraded && !isSimulated ? "var(--color-warn-ink)" : "var(--color-accent-soft-ink)";

  const primaryLimitation = recommendation.limitations.find(
    (item) => !(isSimulated && /sample gta|demo|not configured/i.test(item)),
  );

  return (
    <article
      aria-labelledby="verdict-heading"
      data-testid="verdict-card"
      className="flex flex-col gap-2 rounded-2xl border p-4"
      style={surfaceStyle}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-bold"
          style={badgeStyle}
        >
          {isDegraded && !isSimulated ? (
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : isCloseCall ? (
            <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : isSimulated ? (
            <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          )}
          <span>{badgeLabel}</span>
        </span>

        <span className="text-xs font-medium tabular-nums" style={{ color: metaColor }}>
          {DATA_BASIS_LABELS[recommendation.dataBasis]}, {formatCheckedTime(generatedAt)}
        </span>
      </div>

      <h2
        id="verdict-heading"
        tabIndex={-1}
        className="m-0 text-xl font-bold leading-snug tracking-tight tabular-nums sm:text-2xl"
        style={{
          color: isDegraded && !isSimulated ? "var(--color-warn-ink)" : "var(--color-ink)",
          textWrap: "balance",
          overflowWrap: "break-word",
        }}
      >
        {buildCompactHeadline(recommendation)}
      </h2>

      <p
        className="m-0 max-w-[56ch] text-sm leading-relaxed sm:text-base"
        style={{
          color: isDegraded && !isSimulated ? "var(--color-warn-ink)" : "var(--color-ink)",
          textWrap: "pretty",
        }}
      >
        {recommendation.rationale}
      </p>

      {primaryLimitation ? (
        <p className="m-0 text-xs leading-snug" style={{ color: metaColor }}>
          {primaryLimitation}
        </p>
      ) : null}
    </article>
  );
}
