import { RefreshCw, Share2 } from "lucide-react";
import { shortenPlaceLabel } from "../recent-trips.ts";

interface TripSummaryBarProps {
  originLabel: string;
  destinationLabel: string;
  isLoading: boolean;
  onEdit: () => void;
  onRefresh: () => void;
  onShare?: () => void;
}

export function TripSummaryBar({
  originLabel,
  destinationLabel,
  isLoading,
  onEdit,
  onRefresh,
  onShare,
}: TripSummaryBarProps) {
  const shortOrigin = shortenPlaceLabel(originLabel);
  const shortDest = shortenPlaceLabel(destinationLabel);

  return (
    <div
      data-testid="trip-summary-bar"
      className="flex items-center justify-between gap-2 rounded-2xl border px-3 py-1.5"
      style={{
        backgroundColor: "var(--color-paper-2)",
        borderColor: "var(--color-rule)",
      }}
    >
      <div className="min-w-0 flex-1 pl-1">
        <p
          className="m-0 truncate text-sm font-semibold"
          style={{ color: "var(--color-ink)" }}
          title={`${originLabel} to ${destinationLabel}`}
        >
          <span>{shortOrigin}</span>
          <span
            className="mx-1.5 font-normal"
            style={{ color: "var(--color-muted)" }}
            aria-hidden="true"
          >
            →
          </span>
          <span className="sr-only"> to </span>
          <span>{shortDest}</span>
        </p>
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          onClick={onEdit}
          data-testid="edit-trip-btn"
          className="wow-btn-quiet inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center whitespace-nowrap rounded-xl px-2.5 text-sm font-semibold"
        >
          Edit
        </button>

        {onShare ? (
          <button
            type="button"
            onClick={onShare}
            aria-label="Share trip link"
            title="Share trip link"
            data-testid="share-trip-btn"
            className="wow-btn-quiet inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl"
          >
            <Share2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          </button>
        ) : null}

        <button
          type="button"
          disabled={isLoading}
          onClick={onRefresh}
          aria-label="Refresh travel times"
          title="Refresh travel times"
          data-testid="refresh-trip-btn"
          className="wow-btn-quiet inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl"
        >
          <RefreshCw
            className={`h-4 w-4 shrink-0${isLoading ? " animate-spin" : ""}`}
            aria-hidden="true"
          />
        </button>
      </div>
    </div>
  );
}
