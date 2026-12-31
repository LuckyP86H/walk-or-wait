import { AlertCircle, AlertTriangle, Info, Loader2, RefreshCw } from "lucide-react";
import type { ApiError, AttributionNotice } from "../../shared/types.ts";

export function DemoModeBanner() {
  return (
    <div
      role="status"
      data-testid="demo-mode-banner"
      className="flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-sm"
      style={{
        backgroundColor: "var(--color-paper-2)",
        borderColor: "var(--color-rule)",
        color: "var(--color-ink-2)",
      }}
    >
      <Info
        className="mt-0.5 h-4 w-4 shrink-0"
        style={{ color: "var(--color-accent)" }}
        aria-hidden="true"
      />
      <p className="m-0">
        <strong style={{ color: "var(--color-ink)" }}>Simulated GTA demo data:</strong> These times,
        departures and service conditions are examples. Do not use them to plan a real trip.
      </p>
    </div>
  );
}

interface DegradedBannerProps {
  notices: string[];
  demoMode?: boolean;
  onRefresh: () => void;
  isLoading: boolean;
}

export function DegradedBanner({ notices, demoMode, onRefresh, isLoading }: DegradedBannerProps) {
  if (notices.length === 0) {
    return null;
  }

  return (
    <div
      role="status"
      data-testid="degraded-banner"
      className="flex flex-col gap-3 rounded-2xl border p-4"
      style={{
        backgroundColor: "var(--color-warn-bg)",
        borderColor: "var(--color-warn-border)",
        color: "var(--color-warn-ink)",
      }}
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
        <div className="flex min-w-0 flex-col gap-1">
          <p className="m-0 text-sm font-bold">
            {demoMode
              ? "Some simulated data is limited"
              : "Some live transit or traffic data is limited"}
          </p>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
            {notices.map((notice) => (
              <li key={notice}>{notice}</li>
            ))}
          </ul>
        </div>
      </div>

      <div>
        <button
          type="button"
          disabled={isLoading}
          onClick={onRefresh}
          className="wow-btn-secondary inline-flex min-h-[44px] cursor-pointer items-center gap-2 whitespace-nowrap rounded-xl px-3.5 py-2 text-sm font-medium"
        >
          <RefreshCw className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{demoMode ? "Refresh sample" : "Refresh live data"}</span>
        </button>
      </div>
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
      className="flex flex-col gap-3"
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
          <span>Checking walking, transit, and driving times…</span>
        </p>

        <button
          type="button"
          onClick={onCancel}
          className="wow-btn-quiet inline-flex min-h-[44px] cursor-pointer items-center rounded-lg px-3 text-sm font-medium"
        >
          Cancel
        </button>
      </div>

      {/* Fixed heights preserve layout geometry to keep CLS near zero */}
      <div className="wow-skeleton-pulse h-[144px] rounded-2xl" aria-hidden="true" />
      <div className="wow-skeleton-pulse h-[120px] rounded-2xl" aria-hidden="true" />
      <div className="wow-skeleton-pulse h-[120px] rounded-2xl" aria-hidden="true" />
      <div className="wow-skeleton-pulse h-[120px] rounded-2xl" aria-hidden="true" />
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
      className="flex flex-col gap-4 rounded-2xl border p-5"
      style={{
        backgroundColor: "var(--color-error-bg)",
        borderColor: "var(--color-error-border)",
        color: "var(--color-error-ink)",
      }}
    >
      <div className="flex items-start gap-3">
        <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
        <div className="min-w-0">
          <h2 id="error-heading" tabIndex={-1} className="m-0 text-lg font-bold">
            Could not compare travel options
          </h2>
          <p className="m-0 mt-1 max-w-[56ch] text-sm leading-relaxed">{error.message}</p>
          <p className="m-0 mt-1 text-sm">
            Your starting point and destination are kept above so you can retry without retyping.
            {error.retryAfterSec ? ` Please wait about ${error.retryAfterSec} seconds.` : ""}
            {error.requestId ? (
              <span className="block text-xs opacity-80">Ref: {error.requestId}</span>
            ) : null}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {error.retryable ? (
          <button
            type="button"
            onClick={onRetry}
            data-testid="retry-btn"
            className="wow-btn-secondary inline-flex min-h-[44px] cursor-pointer items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2 text-sm font-medium"
          >
            <RefreshCw className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Try again</span>
          </button>
        ) : null}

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

export function IdlePrompt() {
  return (
    <div
      className="flex flex-col gap-1.5 rounded-2xl p-5"
      style={{
        backgroundColor: "var(--color-paper-2)",
        color: "var(--color-ink)",
      }}
    >
      <h2 className="m-0 text-lg font-bold" style={{ textWrap: "balance" }}>
        Your options will appear here
      </h2>
      <p
        className="m-0 max-w-[58ch] text-sm leading-relaxed"
        style={{ color: "var(--color-ink-2)", textWrap: "pretty" }}
      >
        Walk, transit, and drive side by side — with the trade-offs spelled out.
      </p>
    </div>
  );
}

interface AttributionFooterProps {
  attributions: AttributionNotice[];
  demoMode: boolean;
}

export function AttributionFooter({ attributions, demoMode }: AttributionFooterProps) {
  return (
    <footer
      data-testid="attribution-footer"
      className="mx-auto max-w-[42.5rem] border-t px-4 pb-8 pt-4 text-sm"
      style={{
        borderColor: "var(--color-rule)",
        color: "var(--color-muted)",
      }}
    >
      {attributions.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {attributions.map((notice) => (
            <li
              key={`${notice.provider}-${notice.text}`}
              className="flex flex-wrap items-center gap-x-2 gap-y-1"
            >
              <span>
                <strong style={{ color: "var(--color-ink-2)" }}>{notice.provider}:</strong>{" "}
                {notice.text}
              </span>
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
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0">
          Walk or Wait compares walking, public transit (TTC, GO Transit, VIVA), and driving across
          the Greater Toronto Area.
          {demoMode ? " Demo mode displays simulated GTA routes when live keys are unset." : ""}
        </p>
      )}
    </footer>
  );
}
