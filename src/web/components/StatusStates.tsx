import { AlertCircle, AlertTriangle, Info, Loader2, RefreshCw } from "lucide-react";
import type { ApiError, AttributionNotice, LiveTtcStatus } from "../../shared/types.ts";

interface StatusNoticeProps {
  demoMode: boolean;
  degradedNotices: string[];
  isStale: boolean;
  liveTtcStatus?: LiveTtcStatus;
}

/**
 * Single calm inline disclosure strip.
 * Never stacks separate Demo + Degraded + Stale banners on top of each other.
 */
export function StatusNotice({
  demoMode,
  degradedNotices,
  isStale,
  liveTtcStatus,
}: StatusNoticeProps) {
  const hasDegraded = degradedNotices.length > 0;
  if (!demoMode && !hasDegraded && !isStale) {
    return null;
  }

  const primaryNotice = degradedNotices[0];
  const isWarning = hasDegraded || isStale;

  return (
    <div
      role="status"
      data-testid="status-notice"
      className="flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-sm leading-snug"
      style={
        isWarning
          ? {
              backgroundColor: "var(--color-warn-bg)",
              borderColor: "var(--color-warn-border)",
              color: "var(--color-warn-ink)",
            }
          : {
              backgroundColor: "var(--color-paper-2)",
              borderColor: "var(--color-rule)",
              color: "var(--color-ink-2)",
            }
      }
    >
      {isWarning ? (
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      ) : (
        <Info
          className="mt-0.5 h-4 w-4 shrink-0"
          style={{ color: "var(--color-accent)" }}
          aria-hidden="true"
        />
      )}

      <p className="m-0 min-w-0">
        {isStale ? (
          <span data-testid="stale-result-notice">
            <strong style={{ color: "var(--color-warn-ink)" }}>Times are over 3 min old</strong> —
            refresh for current arrivals.
            {demoMode || hasDegraded ? " " : ""}
          </span>
        ) : null}

        {demoMode ? (
          <span data-testid="demo-mode-banner">
            <strong style={{ color: isWarning ? "var(--color-warn-ink)" : "var(--color-ink)" }}>
              Sample GTA data:
            </strong>{" "}
            {hasDegraded || isStale
              ? "Example times only (not for real trips)."
              : "Example times only — do not use for real trip planning."}
            {hasDegraded ? " " : ""}
          </span>
        ) : null}

        {hasDegraded && primaryNotice ? (
          <span data-testid="degraded-banner">{primaryNotice}</span>
        ) : null}

        {!demoMode && !hasDegraded && !isStale && liveTtcStatus?.note ? (
          <span>{liveTtcStatus.note}</span>
        ) : null}
      </p>
    </div>
  );
}

interface LoadingSkeletonProps {
  onCancel: () => void;
}

export function LoadingSkeleton({ onCancel }: LoadingSkeletonProps) {
  return (
    <div
      role="status"
      data-testid="loading-skeleton"
      aria-label="Checking walking, public transit, and driving times"
      className="flex flex-col gap-2.5"
    >
      <div className="flex items-center justify-between gap-3">
        <p
          className="m-0 inline-flex items-center gap-2 text-sm font-medium"
          style={{ color: "var(--color-ink-2)" }}
        >
          <Loader2
            className="h-4 w-4 shrink-0 animate-spin"
            style={{ color: "var(--color-accent)" }}
            aria-hidden="true"
          />
          <span>Checking options…</span>
        </p>

        <button
          type="button"
          onClick={onCancel}
          className="wow-btn-quiet inline-flex min-h-[44px] cursor-pointer items-center rounded-xl px-3 text-sm font-medium"
        >
          Cancel
        </button>
      </div>

      {/* Fixed heights match simplified Verdict + 3 compact Mode cards for near-zero CLS */}
      <div className="wow-skeleton-pulse h-[116px] rounded-2xl" aria-hidden="true" />
      <div className="wow-skeleton-pulse h-[96px] rounded-2xl" aria-hidden="true" />
      <div className="wow-skeleton-pulse h-[96px] rounded-2xl" aria-hidden="true" />
      <div className="wow-skeleton-pulse h-[96px] rounded-2xl" aria-hidden="true" />
    </div>
  );
}

interface ErrorPanelProps {
  error: ApiError;
  onRetry: () => void;
  onEditTrip: () => void;
}

export function ErrorPanel({ error, onRetry, onEditTrip }: ErrorPanelProps) {
  return (
    <div
      role="alert"
      data-testid="error-panel"
      className="flex flex-col gap-3 rounded-2xl border p-4"
      style={{
        backgroundColor: "var(--color-error-bg)",
        borderColor: "var(--color-error-border)",
        color: "var(--color-error-ink)",
      }}
    >
      <div className="flex items-start gap-2.5">
        <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
        <div className="min-w-0">
          <h2 className="m-0 text-base font-bold">Could not load travel times</h2>
          <p className="m-0 mt-1 max-w-[54ch] text-sm leading-snug">{error.message}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onRetry}
          data-testid="retry-btn"
          className="wow-btn-secondary inline-flex min-h-[44px] cursor-pointer items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2 text-sm font-medium"
        >
          <RefreshCw className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Try again</span>
        </button>

        <button
          type="button"
          onClick={onEditTrip}
          className="inline-flex min-h-[44px] cursor-pointer items-center whitespace-nowrap rounded-xl px-3 py-2 text-sm font-medium"
          style={{ color: "var(--color-error-ink)", backgroundColor: "transparent" }}
        >
          Edit trip
        </button>
      </div>
    </div>
  );
}

interface AttributionFooterProps {
  attributions: AttributionNotice[];
}

export function AttributionFooter({ attributions }: AttributionFooterProps) {
  return (
    <footer
      data-testid="attribution-footer"
      className="mx-auto w-full max-w-[38rem] border-t px-4 py-4 text-xs"
      style={{
        borderColor: "var(--color-rule)",
        color: "var(--color-muted)",
      }}
    >
      {attributions.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {attributions.map((notice) => (
            <span
              key={`${notice.provider}-${notice.text}`}
              className="inline-flex flex-wrap gap-1.5"
            >
              <span>{notice.provider}</span>
              {notice.termsUrl ? (
                <a
                  href={notice.termsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline"
                  style={{ color: "var(--color-ink-2)" }}
                >
                  Terms
                </a>
              ) : null}
              {notice.privacyUrl ? (
                <a
                  href={notice.privacyUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline"
                  style={{ color: "var(--color-ink-2)" }}
                >
                  Privacy
                </a>
              ) : null}
            </span>
          ))}
        </div>
      ) : (
        <p className="m-0">Walk-or-Wait · Greater Toronto Area</p>
      )}
    </footer>
  );
}
