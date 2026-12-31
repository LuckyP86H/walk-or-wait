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
  formatFreshnessBadge,
  formatMinutes,
  MODE_LABELS,
} from "../scenarios.ts";

interface ModeCardProps {
  estimate: ModeEstimate;
  score: ModeScore | undefined;
  recommended: boolean;
  departureTime: string;
  deltaMinutes?: number | null;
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
      return "Service disruption";
    case "major":
      return "Major delay";
    case "minor":
      return "Minor delay";
    case "info":
      return "Advisory";
  }
}

function summarizeService(estimate: ModeEstimate): string {
  if (estimate.status === "unavailable") {
    return estimate.unavailableReason ?? "Currently unavailable for this trip";
  }

  if (estimate.mode === "transit") {
    const rideLegs = estimate.legs.filter((leg) => leg.kind === "ride");
    if (rideLegs.length > 0) {
      return rideLegs
        .map((leg) => {
          const parts = [leg.agency, leg.lineShortName ?? leg.lineName].filter(Boolean);
          return parts.length > 0 ? parts.join(" ") : leg.label;
        })
        .join(" to ");
    }
    return "Public transit route";
  }

  const dist = formatDistance(estimate.distanceMeters);
  if (estimate.mode === "walk") {
    return dist ? `${dist} direct walk` : "Direct walking route";
  }

  return dist ? `${dist} by road` : "Road route";
}

function summarizeBreakdown(estimate: ModeEstimate): string {
  if (estimate.status === "unavailable") {
    return estimate.unavailableReason ?? "No route estimate returned right now.";
  }

  if (estimate.legs.length > 0) {
    return estimate.legs
      .map((leg) => {
        const mins = formatMinutes(leg.durationMinutes);
        if (leg.kind === "wait") {
          return `${mins} wait`;
        }
        if (leg.kind === "park") {
          return `+${mins} parking`;
        }
        if (leg.kind === "transfer") {
          return `${mins} transfer`;
        }
        if (leg.kind === "ride") {
          return `${mins} ride`;
        }
        if (leg.kind === "drive") {
          return `${mins} drive`;
        }
        return `${mins} walk`;
      })
      .join(", ");
  }

  if (estimate.mode === "drive" && estimate.parkingBufferMinutes) {
    return `Includes about ${Math.round(estimate.parkingBufferMinutes)} min parking buffer`;
  }

  return "Door-to-door estimate";
}

export function ModeCard({
  estimate,
  score,
  recommended,
  departureTime,
  deltaMinutes,
}: ModeCardProps) {
  const freshness = formatFreshnessBadge(estimate.freshness);
  const isAvailable =
    estimate.status === "available" &&
    estimate.doorToDoorMinutes !== null &&
    Number.isFinite(estimate.doorToDoorMinutes);

  const freshnessStyle =
    freshness.tone === "live"
      ? { backgroundColor: "var(--color-accent-soft)", color: "var(--color-accent-soft-ink)" }
      : freshness.tone === "warn"
        ? { backgroundColor: "var(--color-warn-bg)", color: "var(--color-warn-ink)" }
        : freshness.tone === "error"
          ? { backgroundColor: "var(--color-error-bg)", color: "var(--color-error-ink)" }
          : { backgroundColor: "var(--color-paper-2)", color: "var(--color-ink-2)" };

  const alerts = estimate.activeAlerts ?? [];
  const simulated = estimate.freshness.source === "demo_fixture";
  const boarding = estimate.legs.find((leg) => leg.kind === "ride");
  const highlights = score?.highlights ?? [];
  const hasExpandableDetails = estimate.legs.length > 0 || (score?.penalties.length ?? 0) > 0;

  return (
    <li
      id={`mode-${estimate.mode}`}
      data-testid={`mode-card-${estimate.mode}`}
      className="flex flex-col gap-2.5 rounded-2xl border p-4"
      style={{
        backgroundColor: isAvailable ? "var(--color-paper)" : "var(--color-paper-2)",
        borderColor: recommended ? "var(--color-accent)" : "var(--color-rule)",
      }}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg"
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

          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <h4 className="m-0 text-base font-bold" style={{ color: "var(--color-ink)" }}>
                {MODE_LABELS[estimate.mode]}
              </h4>
              {deltaMinutes ? (
                <span
                  className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium"
                  style={{ backgroundColor: "var(--color-paper-2)", color: "var(--color-ink-2)" }}
                >
                  +{Math.round(deltaMinutes)} min vs. recommended
                </span>
              ) : null}

              {recommended ? (
                <span
                  className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-bold"
                  style={{
                    backgroundColor: "var(--color-accent-soft)",
                    color: "var(--color-accent-soft-ink)",
                  }}
                >
                  {simulated ? "Sample choice" : "Recommended"}
                </span>
              ) : null}

              <span
                className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium"
                style={freshnessStyle}
              >
                {simulated ? "Simulated" : freshness.label}
              </span>
            </div>

            <span className="text-sm" style={{ color: "var(--color-ink-2)" }}>
              {summarizeService(estimate)}
            </span>
          </div>
        </div>

        <div className="shrink-0 text-right tabular-nums">
          {isAvailable && estimate.doorToDoorMinutes !== null ? (
            <>
              <span
                className="block text-xl font-bold leading-tight"
                style={{ color: "var(--color-ink)" }}
              >
                {formatMinutes(estimate.doorToDoorMinutes)}
              </span>
              <span className="block text-xs" style={{ color: "var(--color-muted)" }}>
                {formatArrivalClock(estimate.doorToDoorMinutes, departureTime)}
              </span>
            </>
          ) : (
            <span className="block text-sm font-semibold" style={{ color: "var(--color-muted)" }}>
              Unavailable
            </span>
          )}
        </div>
      </div>

      <p className="m-0 text-sm tabular-nums" style={{ color: "var(--color-ink)" }}>
        {summarizeBreakdown(estimate)}
      </p>
      {estimate.mode === "transit" && isAvailable && (
        <p className="m-0 text-sm">
          {boarding?.departureTime
            ? `Catch the ${formatBoardingTime(boarding.departureTime)}${boarding.stopName ? ` from ${boarding.stopName}` : ""}.`
            : "Boarding time unavailable for this itinerary."}
        </p>
      )}

      {highlights.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {highlights.map((highlight) => (
            <span
              key={highlight}
              className="inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium"
              style={{
                backgroundColor: "var(--color-paper-2)",
                color: "var(--color-ink-2)",
              }}
            >
              {highlight}
            </span>
          ))}
        </div>
      ) : null}

      {alerts.length > 0 ? (
        <div
          className="flex flex-col gap-1 rounded-xl border p-3 text-sm"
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

      {hasExpandableDetails || estimate.externalMapUrl ? (
        <div
          className="mt-0.5 flex flex-wrap items-center justify-between gap-2 border-t pt-1.5"
          style={{ borderColor: "var(--color-rule)" }}
        >
          {hasExpandableDetails ? (
            <details className="wow-details min-w-0 flex-1">
              <summary
                className="inline-flex min-h-[44px] cursor-pointer list-none items-center gap-1.5 text-sm font-medium"
                style={{ color: "var(--color-ink-2)" }}
              >
                <span>{MODE_LABELS[estimate.mode]} trip details</span>
                <ChevronDown className="wow-chevron h-4 w-4 shrink-0" aria-hidden="true" />
              </summary>
              <ul
                className="m-0 mb-2 flex list-none flex-col gap-1.5 p-0 text-sm"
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
                      {leg.kind === "ride" && leg.stopName ? ` · Board at ${leg.stopName}` : ""}
                      {leg.arrivalStop ? ` · Exit at ${leg.arrivalStop}` : ""}
                      {leg.departureTime ? ` · ${formatBoardingTime(leg.departureTime)}` : ""}
                    </span>
                    <span className="shrink-0 font-medium" style={{ color: "var(--color-ink)" }}>
                      {formatMinutes(leg.durationMinutes)}
                    </span>
                  </li>
                ))}
                {score?.penalties.map((penalty) => (
                  <li
                    key={penalty.code}
                    className="text-xs"
                    style={{ color: "var(--color-muted)" }}
                  >
                    Ranking adjustment +{penalty.minutes} min: {penalty.reason}
                  </li>
                ))}
              </ul>
              {estimate.mode === "transit" &&
              estimate.doorToDoorMinutes !== null &&
              estimate.legs.reduce((total, leg) => total + leg.durationMinutes, 0) !==
                Math.round(estimate.doorToDoorMinutes) ? (
                <p className="m-0 mb-2 text-xs" style={{ color: "var(--color-muted)" }}>
                  Leg times are approximate and may not add up to the door-to-door estimate.
                </p>
              ) : null}
            </details>
          ) : null}

          {estimate.externalMapUrl ? (
            <a
              href={estimate.externalMapUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="wow-btn-quiet inline-flex min-h-[44px] items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-sm font-medium no-underline"
            >
              <span>Open {MODE_LABELS[estimate.mode]} in Maps (new tab)</span>
              <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            </a>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function formatBoardingTime(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(iso));
}
