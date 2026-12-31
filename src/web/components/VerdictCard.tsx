import { AlertTriangle, CheckCircle2, Clock } from "lucide-react";
import type { CompareRecommendation } from "../../shared/types.ts";

interface VerdictCardProps {
  recommendation: CompareRecommendation;
  generatedAt: string;
  demoMode: boolean;
}

function formatCheckedTime(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) {
    return "Updated just now";
  }
  return `Checked ${new Date(parsed).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
}

export function VerdictCard({ recommendation, generatedAt, demoMode }: VerdictCardProps) {
  const isDegraded = recommendation.confidence === "degraded";
  const isCloseCall = recommendation.confidence === "close_call";

  const badgeLabel = isDegraded
    ? "Best available estimate"
    : isCloseCall
      ? "Close call"
      : "Recommended";

  const surfaceStyle = isDegraded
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

  const badgeStyle = isDegraded
    ? {
        backgroundColor: "var(--color-warn-ink)",
        color: "var(--color-warn-bg)",
      }
    : {
        backgroundColor: "var(--color-accent)",
        color: "var(--color-accent-ink)",
      };

  const metaColor = isDegraded ? "var(--color-warn-ink)" : "var(--color-accent-soft-ink)";

  return (
    <article
      aria-labelledby="verdict-heading"
      data-testid="verdict-card"
      className="flex flex-col gap-2.5 rounded-2xl border p-5"
      style={surfaceStyle}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-sm font-bold"
          style={badgeStyle}
        >
          {isDegraded ? (
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          ) : isCloseCall ? (
            <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          <span>{demoMode ? "Example only" : badgeLabel}</span>
        </span>

        <span className="text-sm font-medium tabular-nums" style={{ color: metaColor }}>
          {demoMode ? "Simulated sample" : "Live check"}, {formatCheckedTime(generatedAt)}
        </span>
      </div>

      <h2
        id="verdict-heading"
        className="m-0 text-2xl font-bold leading-snug tracking-tight tabular-nums"
        style={{
          color: isDegraded ? "var(--color-warn-ink)" : "var(--color-ink)",
          textWrap: "balance",
          overflowWrap: "break-word",
        }}
      >
        {demoMode ? "Sample: " : ""}
        {recommendation.headline}
      </h2>

      <p
        className="m-0 max-w-[58ch] text-base leading-relaxed"
        style={{
          color: isDegraded ? "var(--color-warn-ink)" : "var(--color-ink)",
          textWrap: "pretty",
        }}
      >
        {recommendation.rationale}
      </p>
      {recommendation.alertJudgment && (
        <p className="m-0 text-sm">
          {(() => {
            const judgment = recommendation.alertJudgment;
            switch (judgment.status) {
              case "assessed":
                return `Jev (TypeSafe): ${Math.round(judgment.probability * 100)}% model probability that the matched notices describe a disruption. This is not the chance of arriving on time.`;
              case "feed_degraded":
                return "TTC alerts are stale or unavailable. Confidence is reduced; Jev did not assess these alerts.";
              case "off":
                return "Jev (TypeSafe) is off. Confidence uses route estimates and observed feed conditions only.";
              case "unavailable":
                return "Jev assessment unavailable for the matching live TTC alert. Showing the baseline recommendation.";
              case "no_alert":
                return "Jev was not called: no live TTC alert matched this route.";
            }
          })()}
        </p>
      )}

      {recommendation.tradeOffs.length > 0 ? (
        <ul
          className="m-0 mt-1 flex list-none flex-col gap-1 border-t p-0 pt-2.5 text-sm"
          style={{
            borderColor: isDegraded ? "var(--color-warn-border)" : "var(--color-rule)",
            color: isDegraded ? "var(--color-warn-ink)" : "var(--color-accent-soft-ink)",
          }}
        >
          {recommendation.tradeOffs.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}
