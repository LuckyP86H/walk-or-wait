import { ArrowUpDown, Loader2, LocateFixed, X } from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { isWithinGtaBounds } from "../../shared/schemas.ts";
import type { PlaceRef, PlaceSuggestion } from "../../shared/types.ts";
import { fetchAutocomplete, resolvePlace } from "../api.ts";
import { formatRecentTripLabel, type RecentTrip } from "../recent-trips.ts";
import { QUICK_SCENARIOS, type QuickScenario } from "../scenarios.ts";

export interface FieldState {
  text: string;
  place: PlaceRef | null;
  isGps?: boolean;
}

interface PlaceComboboxProps {
  id: string;
  label: string;
  placeholder: string;
  testId: string;
  value: string;
  invalid: boolean;
  disabled: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  describedBy?: string;
  onTextChange: (nextText: string) => void;
  onSelectPlace: (place: PlaceRef) => void;
  onClear: () => void;
}

function createSessionToken(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `sess-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function PlaceCombobox({
  id,
  label,
  placeholder,
  testId,
  value,
  invalid,
  disabled,
  inputRef,
  describedBy,
  onTextChange,
  onSelectPlace,
  onClear,
}: PlaceComboboxProps) {
  const listboxId = useId();
  const [open, setOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  const sessionTokenRef = useRef<string>(createSessionToken());
  const abortRef = useRef<AbortController | null>(null);
  const resolveSeqRef = useRef(0);
  const debounceRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (debounceRef.current !== null) {
        window.clearTimeout(debounceRef.current);
      }
      abortRef.current?.abort();
    };
  }, []);

  function runAutocomplete(query: string) {
    if (debounceRef.current !== null) {
      window.clearTimeout(debounceRef.current);
    }
    abortRef.current?.abort();

    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setSuggestions([]);
      setOpen(false);
      setActiveIndex(-1);
      setLoadingSuggestions(false);
      return;
    }

    setLoadingSuggestions(true);
    debounceRef.current = window.setTimeout(async () => {
      const controller = new AbortController();
      abortRef.current = controller;

      const result = await fetchAutocomplete(
        { query: trimmed, sessionToken: sessionTokenRef.current },
        controller.signal,
      );

      if (controller.signal.aborted) {
        return;
      }

      setLoadingSuggestions(false);
      if (result.ok && result.data.suggestions.length > 0) {
        setSuggestions(result.data.suggestions);
        setOpen(true);
        setActiveIndex(-1);
      } else {
        setSuggestions([]);
        setOpen(false);
        setActiveIndex(-1);
      }
    }, 180);
  }

  async function chooseSuggestion(suggestion: PlaceSuggestion) {
    const seq = ++resolveSeqRef.current;
    setOpen(false);
    setActiveIndex(-1);
    setSuggestions([]);

    if (suggestion.coords) {
      onSelectPlace({
        label: suggestion.label,
        placeId: suggestion.placeId,
        coords: suggestion.coords,
      });
      sessionTokenRef.current = createSessionToken();
      return;
    }

    onTextChange(suggestion.label);
    const resolved = await resolvePlace({
      placeId: suggestion.placeId,
      sessionToken: sessionTokenRef.current,
      label: suggestion.label,
    });
    sessionTokenRef.current = createSessionToken();

    if (seq !== resolveSeqRef.current) {
      return; // a newer pick/text superseded this resolve; never auto-submit stale
    }
    if (resolved.ok) {
      onSelectPlace(resolved.data.place);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (!open || suggestions.length === 0) {
      if (event.key === "ArrowDown" && value.trim().length >= 2) {
        event.preventDefault();
        runAutocomplete(value);
      }
      return;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % suggestions.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
    } else if (event.key === "Enter" && activeIndex >= 0) {
      event.preventDefault();
      const chosen = suggestions[activeIndex];
      if (chosen) {
        void chooseSuggestion(chosen);
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      setActiveIndex(-1);
    }
  }

  const activeDescendantId =
    open && activeIndex >= 0 ? `${listboxId}-option-${activeIndex}` : undefined;

  return (
    <div className="relative flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>

      <div className="relative flex items-center">
        <input
          ref={inputRef}
          id={id}
          name={id}
          type="text"
          role="combobox"
          autoComplete="off"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-activedescendant={activeDescendantId}
          aria-describedby={describedBy}
          aria-invalid={invalid || undefined}
          disabled={disabled}
          value={value}
          placeholder={placeholder}
          data-testid={testId}
          onChange={(event) => {
            const nextText = event.target.value;
            resolveSeqRef.current += 1;
            onTextChange(nextText);
            runAutocomplete(nextText);
          }}
          onFocus={() => {
            if (suggestions.length > 0) {
              setOpen(true);
            } else if (value.trim().length >= 2) {
              runAutocomplete(value);
            }
          }}
          onBlur={() => {
            window.setTimeout(() => {
              setOpen(false);
              setActiveIndex(-1);
            }, 140);
          }}
          onKeyDown={handleKeyDown}
          className={`wow-input min-h-[48px] w-full rounded-xl py-2.5 pl-3.5 text-base leading-snug ${
            value.length > 0 || loadingSuggestions ? "pr-12" : "pr-3.5"
          }`}
        />

        {loadingSuggestions ? (
          <Loader2
            className="pointer-events-none absolute right-3.5 h-4 w-4 animate-spin"
            style={{ color: "var(--color-muted)" }}
            aria-hidden="true"
          />
        ) : value.length > 0 ? (
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              onClear();
              setSuggestions([]);
              setOpen(false);
              setActiveIndex(-1);
              inputRef.current?.focus();
            }}
            aria-label={`Clear ${label.toLowerCase()}`}
            className="wow-btn-quiet absolute right-0.5 inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-lg"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {open && suggestions.length > 0 ? (
        <div
          id={listboxId}
          role="listbox"
          aria-label={`${label} suggestions`}
          className="wow-listbox absolute left-0 right-0 top-[calc(100%+4px)] z-20 max-h-60 overflow-y-auto rounded-xl p-1"
        >
          {suggestions.map((suggestion, index) => {
            const isActive = index === activeIndex;
            return (
              <div
                key={suggestion.placeId}
                id={`${listboxId}-option-${index}`}
                role="option"
                tabIndex={-1}
                aria-selected={isActive}
                onMouseDown={(event) => {
                  event.preventDefault();
                }}
                onClick={() => {
                  void chooseSuggestion(suggestion);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    void chooseSuggestion(suggestion);
                  }
                }}
                className="flex min-h-[44px] cursor-pointer flex-col justify-center gap-0.5 rounded-lg px-3 py-2"
                style={{
                  backgroundColor: isActive ? "var(--color-paper-2)" : "transparent",
                }}
              >
                <span
                  className="text-sm font-medium leading-snug"
                  style={{ color: "var(--color-ink)" }}
                >
                  {suggestion.primaryText}
                </span>
                {suggestion.secondaryText ? (
                  <span className="text-xs leading-snug" style={{ color: "var(--color-muted)" }}>
                    {suggestion.secondaryText}
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

interface TripSearchProps {
  origin: FieldState;
  destination: FieldState;
  recentTrips: readonly RecentTrip[];
  isLoading: boolean;
  showQuickScenarios: boolean;
  showCancelEdit: boolean;
  feedbackMessage: string | null;
  feedbackIsError: boolean;
  invalidField: "origin" | "destination" | null;
  originInputRef: RefObject<HTMLInputElement | null>;
  destinationInputRef: RefObject<HTMLInputElement | null>;
  onOriginTextChange: (text: string) => void;
  onDestinationTextChange: (text: string) => void;
  onOriginSelect: (place: PlaceRef) => void;
  onDestinationSelect: (place: PlaceRef) => void;
  onSwap: () => void;
  onSubmit: () => void;
  onCancelEdit?: () => void;
  onSelectScenario: (scenario: QuickScenario) => void;
  onSelectRecentTrip: (trip: RecentTrip) => void;
  onClearRecentTrips: () => void;
  onLocationResolved: (place: PlaceRef) => void;
  onLocationFeedback: (message: string, isError: boolean) => void;
}

export function TripSearch({
  origin,
  destination,
  recentTrips,
  isLoading,
  showQuickScenarios,
  showCancelEdit,
  feedbackMessage,
  feedbackIsError,
  invalidField,
  originInputRef,
  destinationInputRef,
  onOriginTextChange,
  onDestinationTextChange,
  onOriginSelect,
  onDestinationSelect,
  onSwap,
  onSubmit,
  onCancelEdit,
  onSelectScenario,
  onSelectRecentTrip,
  onClearRecentTrips,
  onLocationResolved,
  onLocationFeedback,
}: TripSearchProps) {
  const [locating, setLocating] = useState(false);
  const geoSeqRef = useRef(0);
  const originTextRef = useRef(origin.text);
  originTextRef.current = origin.text;

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSubmit();
  }

  function handleUseCurrentLocation() {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      onLocationFeedback(
        "Location is not available in this browser. Type a GTA starting address instead.",
        true,
      );
      originInputRef.current?.focus();
      return;
    }

    setLocating(true);
    const geoSeq = ++geoSeqRef.current;
    const originTextAtRequest = origin.text;
    onLocationFeedback("Finding your location…", false);

    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLocating(false);
        if (geoSeq !== geoSeqRef.current || originTextRef.current !== originTextAtRequest) {
          return; // user typed/submitted meanwhile; do not overwrite
        }
        const coords = {
          lat: Number(position.coords.latitude.toFixed(6)),
          lng: Number(position.coords.longitude.toFixed(6)),
        };

        if (!isWithinGtaBounds(coords)) {
          onLocationFeedback(
            "Current location is outside the GTA. Type a GTA starting address instead.",
            true,
          );
          originInputRef.current?.focus();
          return;
        }

        onLocationResolved({
          label: "Current location",
          coords,
        });
        destinationInputRef.current?.focus();
      },
      (geoError) => {
        setLocating(false);
        if (geoError.code === geoError.PERMISSION_DENIED) {
          onLocationFeedback(
            "Location permission denied. Type a GTA starting address or station above.",
            true,
          );
        } else if (geoError.code === geoError.TIMEOUT) {
          onLocationFeedback(
            "Could not get a GPS fix in time. Type your starting address or try again.",
            true,
          );
        } else {
          onLocationFeedback(
            "Current location is unavailable. Type a GTA starting address above.",
            true,
          );
        }
        originInputRef.current?.focus();
      },
      {
        enableHighAccuracy: false,
        timeout: 8_000,
        maximumAge: 60_000,
      },
    );
  }

  const feedbackId = feedbackMessage ? "trip-form-feedback" : undefined;

  return (
    <section aria-labelledby="planner-heading" className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <h1
          id="planner-heading"
          className="m-0 text-2xl font-bold leading-tight tracking-tight sm:text-[1.75rem]"
          style={{ color: "var(--color-ink)", textWrap: "balance", overflowWrap: "break-word" }}
        >
          Where are you headed?
        </h1>

        {showCancelEdit && onCancelEdit ? (
          <button
            type="button"
            onClick={onCancelEdit}
            className="wow-btn-quiet inline-flex min-h-[44px] cursor-pointer items-center rounded-xl px-3 text-sm font-medium"
          >
            Done
          </button>
        ) : null}
      </div>

      <form onSubmit={handleFormSubmit} noValidate className="flex flex-col gap-3">
        <div
          className="flex flex-col gap-2.5 rounded-2xl p-3.5"
          style={{ backgroundColor: "var(--color-paper-2)" }}
        >
          <div className="grid grid-cols-[14px_minmax(0,1fr)_44px] items-center gap-x-2.5 gap-y-2.5">
            {/* Row 1: Origin */}
            <div className="flex justify-center" aria-hidden="true">
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full border-2"
                style={{
                  borderColor: "var(--color-ink-2)",
                  backgroundColor: "var(--color-paper-2)",
                }}
              />
            </div>

            <PlaceCombobox
              id="origin-input"
              label="From"
              placeholder="From — address or station"
              testId="origin-input"
              value={origin.text}
              invalid={invalidField === "origin"}
              disabled={isLoading}
              inputRef={originInputRef}
              describedBy={feedbackId}
              onTextChange={onOriginTextChange}
              onSelectPlace={onOriginSelect}
              onClear={() => onOriginTextChange("")}
            />

            <button
              type="button"
              disabled={isLoading || locating}
              onClick={handleUseCurrentLocation}
              aria-label="Use current location"
              title="Use current location"
              data-testid="use-location-btn"
              className="wow-btn-quiet inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl"
            >
              {locating ? (
                <Loader2 className="h-5 w-5 shrink-0 animate-spin" aria-hidden="true" />
              ) : (
                <LocateFixed className="h-5 w-5 shrink-0" aria-hidden="true" />
              )}
            </button>

            {/* Row 2: Destination */}
            <div className="flex justify-center" aria-hidden="true">
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-[2px]"
                style={{ backgroundColor: "var(--color-accent)" }}
              />
            </div>

            <PlaceCombobox
              id="destination-input"
              label="To"
              placeholder="Where to?"
              testId="destination-input"
              value={destination.text}
              invalid={invalidField === "destination"}
              disabled={isLoading}
              inputRef={destinationInputRef}
              describedBy={feedbackId}
              onTextChange={onDestinationTextChange}
              onSelectPlace={onDestinationSelect}
              onClear={() => onDestinationTextChange("")}
            />

            <button
              type="button"
              disabled={isLoading}
              onClick={onSwap}
              aria-label="Swap starting point and destination"
              title="Swap starting point and destination"
              data-testid="swap-btn"
              className="wow-btn-quiet inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl"
            >
              <ArrowUpDown className="h-5 w-5 shrink-0" aria-hidden="true" />
            </button>
          </div>

          {feedbackMessage ? (
            <p
              id="trip-form-feedback"
              role={feedbackIsError ? "alert" : undefined}
              aria-live={feedbackIsError ? undefined : "polite"}
              className="m-0 px-1 text-sm"
              style={{
                color: feedbackIsError ? "var(--color-error-ink)" : "var(--color-ink-2)",
                fontWeight: feedbackIsError ? 500 : 400,
              }}
            >
              {feedbackMessage}
            </p>
          ) : null}
        </div>

        <button
          type="submit"
          disabled={isLoading}
          data-testid="compare-submit"
          className="wow-btn-primary inline-flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 py-3 text-base font-bold"
        >
          {isLoading ? (
            <>
              <Loader2 className="h-5 w-5 shrink-0 animate-spin" aria-hidden="true" />
              <span>Checking options…</span>
            </>
          ) : (
            <span>Compare options</span>
          )}
        </button>
      </form>

      {/* Single reused 3-chip slot below CTA: Recent trips when saved, otherwise 3 quiet examples */}
      {showQuickScenarios ? (
        recentTrips.length > 0 ? (
          <div className="flex flex-col gap-1.5 pt-1">
            <div className="flex items-center justify-between gap-2">
              <h2
                id="recent-trips-heading"
                className="m-0 text-sm font-medium"
                style={{ color: "var(--color-muted)" }}
              >
                Recent
              </h2>
              <button
                type="button"
                disabled={isLoading}
                onClick={onClearRecentTrips}
                data-testid="clear-recent-trips"
                className="wow-btn-quiet inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-lg px-2.5 text-sm font-medium"
              >
                Clear
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {recentTrips.map((trip, index) => (
                <button
                  key={trip.id}
                  type="button"
                  disabled={isLoading}
                  data-testid={`recent-trip-${index}`}
                  onClick={() => onSelectRecentTrip(trip)}
                  className="wow-chip inline-flex min-h-[44px] max-w-full cursor-pointer items-center justify-center truncate rounded-xl px-3.5 py-2 text-sm font-medium"
                >
                  <span className="truncate">{formatRecentTripLabel(trip)}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <fieldset className="m-0 flex flex-col gap-2 border-0 p-0 pt-1">
            <legend className="mb-1.5 text-sm font-medium" style={{ color: "var(--color-muted)" }}>
              Try an example
            </legend>
            <div className="flex flex-wrap gap-2">
              {QUICK_SCENARIOS.map((scenario) => (
                <button
                  key={scenario.id}
                  type="button"
                  disabled={isLoading}
                  data-testid={scenario.testId}
                  onClick={() => onSelectScenario(scenario)}
                  className="wow-chip inline-flex min-h-[44px] cursor-pointer items-center justify-center whitespace-nowrap rounded-xl px-3.5 py-2 text-sm font-medium"
                >
                  {scenario.label}
                </button>
              ))}
            </div>
          </fieldset>
        )
      ) : null}
    </section>
  );
}
