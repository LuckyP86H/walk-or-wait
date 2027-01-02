import {
  AlertTriangle,
  Car,
  ChevronDown,
  ExternalLink,
  Footprints,
  TrainFront,
} from "lucide-react";
import type {
  ModeEstimate,
  ModeScore,
  TransitAlertSeverity,
  TravelMode,
} from "../../shared/types.ts";
import {
  formatArrivalClock,
  formatDistance,
  formatMinuteRange,
  formatMinutes,
  getModeWarningBadge,
  MODE_LABELS,
} from "../scenarios.ts";

interface ModeCardProps {
  estimate: ModeEstimate;
  score: ModeScore | undefined;
  recommended: boolean;
  generatedAt: string;
}

function ModeIcon({ mode }: { mode: TravelMode }) {
  if (mode === "walk") {
    return <Footprints className="h-5 w-5 shrink-0" aria-hidden="true" />;
  }
  if (mode === "drive") {
    return <Car className="h-5 w-5 shrink-0" aria-hidden="true" />;
  }
  return <TrainFront className="h-5 w-5 shrink-0" aria-hidden="true" />;
}

function alertSeverityLabel(severity: TransitAlertSeverity): string {
  switch (severity) {
    case "severe":
      return "Disruption";
    case "major":
      return "Major delay";
    case "minor":
      return "Minor delay";
    case "info":
      return "Advisory";
  }
}

function formatLineTag(estimate: ModeEstimate): string | null {
  if (estimate.mode !== "transit" || estimate.status !== "available") {
    return null;
  }
  const rideLegs = estimate.legs.filter((leg) => leg.kind === "ride");
  if (rideLegs.length === 0) {
    return null;
  }
  return rideLegs
    .slice(0, 2)
    .map((leg) => [leg.agency, leg.lineShortName ?? leg.lineName].filter(Boolean).join(" "))
    .filter(Boolean)
    .join(" → ");
}

function buildOneLineTakeaway(estimate: ModeEstimate): string {
  if (estimate.status === "unavailable") {
    return estimate.unavailableReason ?? "Currently unavailable for this trip";
  }

  if (estimate.mode === "walk") {
    const dist = formatDistance(estimate.distanceMeters);
    return dist ? `${dist} direct walk` : "Direct walk, no waiting";
  }

  if (estimate.mode === "drive") {
    const parts: string[] = [];
    if (estimate.trafficDelayMinutes && estimate.trafficDelayMinutes >= 5) {
      parts.push(`+${Math.round(estimate.trafficDelayMinutes)} min traffic`);
    }
    const parking = estimate.parkingBufferMinutes ?? 0;
    if (parking > 0) {
      parts.push(`includes ~${Math.round(parking)} min parking`);
    } else {
      const dist = formatDistance(estimate.distanceMeters);
      if (dist) {
        parts.push(`${dist} by road`);
      }
    }
    return parts.length > 0 ? parts.join(" · ") : "Direct drive";
  }

  // Transit takeaway: lead with the most actionable signal (alert, bunching, wait, or transfers)
  const severeOrMajor = estimate.activeAlerts?.find(
    (alert) => alert.severity === "severe" || alert.severity === "major",
  );
  if (severeOrMajor) {
    return `${severeOrMajor.agency} ${alertSeverityLabel(severeOrMajor.severity).toLowerCase()} on route`;
  }
  if (estimate.bunched) {
    return typeof estimate.waitMinutes === "number"
      ? `Bunched vehicles · ${Math.round(estimate.waitMinutes)} min wait`
      : "Vehicles bunched — wait may slip";
  }
  if (typeof estimate.waitMinutes === "number" && estimate.waitMinutes > 0) {
    const transfers = estimate.transferCount ?? 0;
    return transfers > 0
      ? `${Math.round(estimate.waitMinutes)} min wait · ${transfers} transfer${transfers === 1 ? "" : "s"}`
      : `${Math.round(estimate.waitMinutes)} min wait · direct`;
  }
  return "Direct transit route";
}

function formatBoardingTime(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(iso));
}

export function ModeCard({ estimate, score, recommended, generatedAt }: ModeCardProps) {
  const isAvailable =
    estimate.status === "available" &&
    estimate.doorToDoorMinutes !== null &&
    Number.isFinite(estimate.doorToDoorMinutes);

  const alerts = estimate.activeAlerts ?? [];
  const hasSevereOrMajorAlert = alerts.some(
    (alert) => alert.severity === "severe" || alert.severity === "major",
  );
  const warningBadge = getModeWarningBadge(estimate.freshness);
  const lineTag = formatLineTag(estimate);

  const minMinutes = score?.minMinutes ?? estimate.minMinutes;
  const maxMinutes = score?.maxMinutes ?? estimate.maxMinutes;

  const hasDetails =
    estimate.legs.length > 0 ||
    alerts.length > 0 ||
    (score?.penalties.length ?? 0) > 0 ||
    Boolean(estimate.externalMapUrl);

  const singleStatusBadge = warningBadge
    ? warningBadge
    : hasSevereOrMajorAlert
      ? ({ label: "Delay", tone: "warn" } as const)
      : null;

  return (
    <li
      data-testid={`mode-card-${estimate.mode}`}
      className="flex flex-col gap-1.5 rounded-2xl border px-3.5 py-3"
      style={{
        backgroundColor: isAvailable ? "var(--color-paper)" : "var(--color-paper-2)",
        borderColor: recommended ? "var(--color-accent)" : "var(--color-rule)",
      }}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
            style={
              recommended
                ? {
                    backgroundColor: "var(--color-accent-soft)",
                    color: "var(--color-accent-soft-ink)",
                  }
                : {
                    backgroundColor: "var(--color-paper-2)",
                    color: "var(--color-ink)",
                  }
            }
          >
            <ModeIcon mode={estimate.mode} />
          </span>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-base font-bold" style={{ color: "var(--color-ink)" }}>
                {MODE_LABELS[estimate.mode]}
              </span>

              {recommended ? (
                <span
                  data-testid="recommended-badge"
                  className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold"
                  style={{
                    backgroundColor: "var(--color-accent-soft)",
                    color: "var(--color-accent-soft-ink)",
                  }}
                >
                  Recommended
                </span>
              ) : null}

              {lineTag ? (
                <span className="text-sm font-medium" style={{ color: "var(--color-ink-2)" }}>
                  {lineTag}
                </span>
              ) : null}

              {singleStatusBadge ? (
                <span
                  className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold"
                  style={
                    singleStatusBadge.tone === "error"
                      ? {
                          backgroundColor: "var(--color-error-bg)",
                          color: "var(--color-error-ink)",
                        }
                      : {
                          backgroundColor: "var(--color-warn-bg)",
                          color: "var(--color-warn-ink)",
                        }
                  }
                >
                  {singleStatusBadge.label}
                </span>
              ) : null}
            </div>

            <p className="m-0 text-sm leading-snug" style={{ color: "var(--color-ink-2)" }}>
              {buildOneLineTakeaway(estimate)}
            </p>
          </div>
        </div>

        <div className="shrink-0 text-right tabular-nums">
          {isAvailable && estimate.doorToDoorMinutes !== null ? (
            <>
              <span
                className="block text-lg font-bold leading-tight"
                style={{ color: "var(--color-ink)" }}
              >
                {formatMinuteRange(estimate.doorToDoorMinutes, minMinutes, maxMinutes)}
              </span>
              <span className="block text-xs" style={{ color: "var(--color-muted)" }}>
                {formatArrivalClock(estimate.doorToDoorMinutes, generatedAt)}
              </span>
            </>
          ) : (
            <span className="block text-sm font-semibold" style={{ color: "var(--color-muted)" }}>
              Unavailable
            </span>
          )}
        </div>
      </div>

      {hasDetails ? (
        <details className="wow-details">
          <summary
            className="inline-flex min-h-[44px] cursor-pointer list-none items-center gap-1 text-xs font-medium"
            style={{ color: "var(--color-muted)" }}
          >
            <span>Details</span>
            <ChevronDown className="wow-chevron h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          </summary>

          <div
            className="flex flex-col gap-2.5 border-t pt-2.5"
            style={{ borderColor: "var(--color-rule)" }}
          >
            {alerts.length > 0 ? (
              <div
                className="flex flex-col gap-1 rounded-xl border p-2.5 text-sm"
                style={{
                  backgroundColor: "var(--color-warn-bg)",
                  borderColor: "var(--color-warn-border)",
                  color: "var(--color-warn-ink)",
                }}
              >
                {alerts.map((alert) => (
                  <div key={alert.id} className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <div className="min-w-0">
                      <span className="font-bold">
                        {alert.agency} {alertSeverityLabel(alert.severity)}:{" "}
                      </span>
                      <span>{alert.headline}</span>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}

            {estimate.legs.length > 0 ? (
              <ul
                className="m-0 flex list-none flex-col gap-1.5 p-0 text-sm"
                style={{ color: "var(--color-ink-2)" }}
              >
                {estimate.legs.map((leg) => (
                  <li
                    key={`${leg.kind}-${leg.label}-${leg.durationMinutes}-${leg.stopName ?? leg.lineShortName ?? "step"}`}
                    className="flex items-baseline justify-between gap-3 tabular-nums"
                  >
                    <span className="min-w-0">
                      {leg.label}
                      {leg.headsign ? ` (toward ${leg.headsign})` : ""}
                      {leg.kind === "ride" && leg.stopName ? ` · ${leg.stopName}` : ""}
                      {leg.departureTime ? ` (${formatBoardingTime(leg.departureTime)})` : ""}
                    </span>
                    <span className="shrink-0 font-medium" style={{ color: "var(--color-ink)" }}>
                      {formatMinutes(leg.durationMinutes)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}

            {score && score.penalties.length > 0 ? (
              <ul
                className="m-0 flex list-none flex-col gap-1 p-0 text-xs"
                style={{ color: "var(--color-muted)" }}
              >
                {score.penalties.map((penalty) => (
                  <li key={penalty.code}>{penalty.reason}</li>
                ))}
              </ul>
            ) : null}

            {estimate.externalMapUrl ? (
              <div>
                <a
                  href={estimate.externalMapUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="wow-btn-quiet inline-flex min-h-[44px] items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-sm font-medium no-underline"
                >
                  <span>Open in Maps</span>
                  <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                </a>
              </div>
            ) : null}
          </div>
        </details>
      ) : null}
    </li>
  );
}
