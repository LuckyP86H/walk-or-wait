import { ArrowUpDown, Loader2, LocateFixed, X } from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { isWithinGtaBounds } from "../../shared/schemas.ts";
import type { PlaceRef, PlaceSuggestion } from "../../shared/types.ts";
import { fetchAutocomplete, resolvePlace } from "../api.ts";
import { QUICK_SCENARIOS, type QuickScenario } from "../scenarios.ts";

interface FieldState {
  text: string;
  place: PlaceRef | null;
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
  describedBy: string;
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
    }, 200);
  }

  async function chooseSuggestion(suggestion: PlaceSuggestion) {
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
      <label htmlFor={id} className="text-sm font-medium" style={{ color: "var(--color-ink-2)" }}>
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
          className="wow-input min-h-[48px] w-full rounded-xl py-2.5 pl-3 pr-12 text-base leading-snug"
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
  children: ReactNode;
  origin: FieldState;
  destination: FieldState;
  activeScenarioId: string | null;
  isLoading: boolean;
  feedbackMessage: string;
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
  onSelectScenario: (scenario: QuickScenario) => void;
  onLocationResolved: (place: PlaceRef) => void;
  onLocationFeedback: (message: string, isError: boolean) => void;
}

export function TripSearch({
  children,
  origin,
  destination,
  activeScenarioId,
  isLoading,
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
  onSelectScenario,
  onLocationResolved,
  onLocationFeedback,
}: TripSearchProps) {
  const [locating, setLocating] = useState(false);

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSubmit();
  }

  function handleUseCurrentLocation() {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      onLocationFeedback(
        "Location services are not available in this browser. Type a GTA starting address above.",
        true,
      );
      originInputRef.current?.focus();
      return;
    }

    setLocating(true);
    onLocationFeedback("Finding your current location…", false);

    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLocating(false);
        const coords = {
          lat: Number(position.coords.latitude.toFixed(6)),
          lng: Number(position.coords.longitude.toFixed(6)),
        };

        if (!isWithinGtaBounds(coords)) {
          onLocationFeedback(
            "Your current location is outside the Greater Toronto Area. Type a GTA starting point instead.",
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
            "Location permission was denied. Type a GTA address, intersection, or station in From.",
            true,
          );
        } else if (geoError.code === geoError.TIMEOUT) {
          onLocationFeedback(
            "Could not get a GPS fix in time. Type your starting address or try again.",
            true,
          );
        } else {
          onLocationFeedback(
            "Current location is unavailable right now. Type a GTA starting address in From.",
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

  return (
    <section aria-labelledby="planner-heading" className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1
          id="planner-heading"
          className="m-0 text-[1.75rem] font-bold leading-tight tracking-tight sm:text-[1.875rem]"
          style={{ color: "var(--color-ink)", textWrap: "balance", overflowWrap: "break-word" }}
        >
          Where are you headed?
        </h1>
        <p
          className="m-0 max-w-[54ch] text-base"
          style={{ color: "var(--color-ink-2)", textWrap: "pretty" }}
        >
          Compare walking, public transit, and driving across the GTA side by side.
        </p>
      </div>

      <form onSubmit={handleFormSubmit} noValidate className="flex flex-col gap-3">
        <div
          className="flex flex-col gap-3 rounded-2xl p-4"
          style={{ backgroundColor: "var(--color-paper-2)" }}
        >
          <div className="grid grid-cols-[16px_minmax(0,1fr)] items-stretch gap-x-3">
            {/* Visual origin-to-destination route rail */}
            <div className="flex flex-col items-center pb-6 pt-10" aria-hidden="true">
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full border-2"
                style={{
                  borderColor: "var(--color-ink-2)",
                  backgroundColor: "var(--color-paper-2)",
                }}
              />
              <span
                className="my-1 min-h-[28px] w-0.5 flex-1"
                style={{ backgroundColor: "var(--color-rule)" }}
              />
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-[2px]"
                style={{ backgroundColor: "var(--color-accent)" }}
              />
            </div>

            <div className="flex min-w-0 flex-col gap-3">
              <PlaceCombobox
                id="origin-input"
                label="From"
                placeholder="Starting address, intersection, or station"
                testId="origin-input"
                value={origin.text}
                invalid={invalidField === "origin"}
                disabled={isLoading}
                inputRef={originInputRef}
                describedBy="trip-form-feedback"
                onTextChange={onOriginTextChange}
                onSelectPlace={onOriginSelect}
                onClear={() => onOriginTextChange("")}
              />

              <PlaceCombobox
                id="destination-input"
                label="To"
                placeholder="Destination, station, or landmark"
                testId="destination-input"
                value={destination.text}
                invalid={invalidField === "destination"}
                disabled={isLoading}
                inputRef={destinationInputRef}
                describedBy="trip-form-feedback"
                onTextChange={onDestinationTextChange}
                onSelectPlace={onDestinationSelect}
                onClear={() => onDestinationTextChange("")}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              disabled={isLoading || locating}
              onClick={handleUseCurrentLocation}
              data-testid="use-location-btn"
              className="wow-btn-quiet inline-flex min-h-[44px] cursor-pointer items-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium"
            >
              {locating ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
              ) : (
                <LocateFixed className="h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              <span>{locating ? "Locating…" : "Use current location"}</span>
            </button>

            <button
              type="button"
              disabled={isLoading}
              onClick={onSwap}
              aria-label="Swap starting point and destination"
              data-testid="swap-btn"
              className="wow-btn-quiet inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium"
            >
              <ArrowUpDown className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Swap</span>
            </button>
          </div>

          <p
            id="trip-form-feedback"
            role={feedbackIsError ? "alert" : undefined}
            aria-live={feedbackIsError ? undefined : "polite"}
            className="m-0 min-h-[1.4em] text-sm"
            style={{
              color: feedbackIsError ? "var(--color-error-ink)" : "var(--color-muted)",
              fontWeight: feedbackIsError ? 500 : 400,
            }}
          >
            {feedbackMessage}
          </p>
        </div>

        {children}
        <button
          type="submit"
          disabled={isLoading}
          data-testid="compare-submit"
          className="wow-btn-primary inline-flex min-h-[50px] w-full cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 py-3 text-base font-bold"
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

      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-2 text-sm font-medium" style={{ color: "var(--color-ink-2)" }}>
          Try an example GTA trip
        </legend>
        <div className="flex flex-wrap gap-2">
          {QUICK_SCENARIOS.map((scenario) => {
            const isActive = activeScenarioId === scenario.id;
            return (
              <button
                key={scenario.id}
                type="button"
                disabled={isLoading}
                aria-pressed={isActive}
                data-testid={scenario.testId}
                onClick={() => onSelectScenario(scenario)}
                className="wow-chip inline-flex min-h-[44px] cursor-pointer items-center justify-center whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium"
              >
                {scenario.label}
              </button>
            );
          })}
        </div>
      </fieldset>
    </section>
  );
}
