import { useEffect, useRef, useState } from "react";
import type { ApiError, CompareResponse, ModeEstimate, PlaceRef } from "../shared/types.ts";
import { compareTrip, fetchAutocomplete, resolvePlace } from "./api.ts";
import { Header } from "./components/Header.tsx";
import { ModeCard } from "./components/ModeCard.tsx";
import {
  AttributionFooter,
  ErrorPanel,
  LoadingSkeleton,
  StatusNotice,
} from "./components/StatusStates.tsx";
import { type FieldState, TripSearch } from "./components/TripSearch.tsx";
import { TripSummaryBar } from "./components/TripSummaryBar.tsx";
import { VerdictCard } from "./components/VerdictCard.tsx";
import {
  clearRecentTrips,
  loadRecentTrips,
  type RecentTrip,
  saveRecentTrip,
} from "./recent-trips.ts";
import type { QuickScenario } from "./scenarios.ts";
import { applyTheme, getInitialTheme, nextTheme, type ThemeMode } from "./theme.ts";

const STALE_RESULT_MS = 3 * 60 * 1000;
const STALE_CHECK_INTERVAL_MS = 30 * 1000;

type AppViewState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "result"; response: CompareResponse; receivedAtMs: number }
  | { status: "degraded"; response: CompareResponse; receivedAtMs: number }
  | { status: "error"; error: ApiError };

function sortEstimatesForDisplay(
  estimates: ModeEstimate[],
  recommendedMode: CompareResponse["recommendation"]["recommendedMode"],
): ModeEstimate[] {
  return [...estimates].sort((a, b) => {
    const aRec = a.mode === recommendedMode ? 0 : 1;
    const bRec = b.mode === recommendedMode ? 0 : 1;
    if (aRec !== bRec) {
      return aRec - bRec;
    }
    const aAvail = a.status === "available" ? 0 : 1;
    const bAvail = b.status === "available" ? 0 : 1;
    if (aAvail !== bAvail) {
      return aAvail - bAvail;
    }
    const aMins = a.doorToDoorMinutes ?? Number.MAX_SAFE_INTEGER;
    const bMins = b.doorToDoorMinutes ?? Number.MAX_SAFE_INTEGER;
    return aMins - bMins;
  });
}

function isSamePlace(a: PlaceRef, b: PlaceRef): boolean {
  if (a.placeId && b.placeId && a.placeId === b.placeId) {
    return true;
  }
  return (
    Math.abs(a.coords.lat - b.coords.lat) <= 0.0001 &&
    Math.abs(a.coords.lng - b.coords.lng) <= 0.0001
  );
}

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => getInitialTheme());
  const [origin, setOrigin] = useState<FieldState>({ text: "", place: null });
  const [destination, setDestination] = useState<FieldState>({ text: "", place: null });
  const [recentTrips, setRecentTrips] = useState<RecentTrip[]>(() => loadRecentTrips());
  const [isEditing, setIsEditing] = useState(true);
  const [isResultStale, setIsResultStale] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string | null; isError: boolean }>({
    message: null,
    isError: false,
  });
  const [invalidField, setInvalidField] = useState<"origin" | "destination" | null>(null);
  const [view, setView] = useState<AppViewState>({ status: "idle" });
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [shareFeedback, setShareFeedback] = useState<string | null>(null);

  const originInputRef = useRef<HTMLInputElement | null>(null);
  const destinationInputRef = useRef<HTMLInputElement | null>(null);
  const activeAbortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const lastSettledResponseRef = useRef<{
    status: "result" | "degraded";
    response: CompareResponse;
    receivedAtMs: number;
  } | null>(null);

  useEffect(() => {
    applyTheme(theme, false);
  }, [theme]);

  useEffect(() => {
    return () => {
      activeAbortRef.current?.abort();
    };
  }, []);

  // Restore focus to the verdict/error heading when a compare settles, so
  // keyboard/screen-reader users are not dropped back to <body>.
  useEffect(() => {
    if (view.status === "result" || view.status === "degraded") {
      document.getElementById("verdict-heading")?.focus({ preventScroll: false });
    } else if (view.status === "error") {
      document.getElementById("error-heading")?.focus({ preventScroll: false });
    }
  }, [view]);

  // Share-link deep link: ?o=label,lat,lng&d=label,lat,lng auto-compares.
  const shareLinkLoadedRef = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: run once on mount for share-link load
  useEffect(() => {
    if (shareLinkLoadedRef.current) return;
    shareLinkLoadedRef.current = true;
    const params = new URLSearchParams(window.location.search);
    const parse = (raw: string | null): PlaceRef | null => {
      if (!raw) return null;
      const parts = raw.split(",");
      if (parts.length < 3) return null;
      const lng = Number(parts[parts.length - 1]);
      const lat = Number(parts[parts.length - 2]);
      const label = parts.slice(0, -2).join(",").trim();
      if (!label || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
      if (lat < 43.2 || lat > 44.6 || lng < -80.2 || lng > -78.8) return null;
      return { label, coords: { lat, lng } };
    };
    const sharedOrigin = parse(params.get("o"));
    const sharedDest = parse(params.get("d"));
    if (sharedOrigin && sharedDest) {
      setOrigin({ text: sharedOrigin.label, place: sharedOrigin, isGps: false });
      setDestination({ text: sharedDest.label, place: sharedDest, isGps: false });
      void executeCompare(sharedOrigin, sharedDest);
    }
  }, []);

  const activeResponse =
    view.status === "result" || view.status === "degraded" ? view.response : null;
  const activeReceivedAtMs =
    view.status === "result" || view.status === "degraded" ? view.receivedAtMs : null;

  // Honest stale-tab guard: marks displayed results >= 3 min old inside the single status notice strip.
  useEffect(() => {
    if (!activeResponse || activeReceivedAtMs === null) {
      setIsResultStale(false);
      return;
    }

    function updateStaleState() {
      const elapsedSinceReceiptMs = Math.max(0, Date.now() - (activeReceivedAtMs ?? Date.now()));
      setIsResultStale(elapsedSinceReceiptMs >= STALE_RESULT_MS);
    }

    updateStaleState();
    const timer = window.setInterval(updateStaleState, STALE_CHECK_INTERVAL_MS);
    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        updateStaleState();
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [activeResponse, activeReceivedAtMs]);

  function cancelInFlightRequest(): number {
    activeAbortRef.current?.abort();
    activeAbortRef.current = null;
    requestSeqRef.current += 1;
    return requestSeqRef.current;
  }

  function handleToggleTheme() {
    setTheme((current) => {
      const updated = nextTheme(current);
      applyTheme(updated, true);
      return updated;
    });
  }

  async function resolveTextIfNeeded(
    field: FieldState,
    signal: AbortSignal,
  ): Promise<{ ok: true; place: PlaceRef } | { ok: false; message: string; aborted?: true }> {
    if (field.place && field.place.label.trim() === field.text.trim()) {
      return { ok: true, place: field.place };
    }

    const trimmed = field.text.trim();
    if (trimmed.length < 2) {
      return { ok: false, message: "Enter a starting point and destination in the GTA." };
    }

    const auto = await fetchAutocomplete({ query: trimmed }, signal);
    if (!auto.ok) {
      return auto.aborted
        ? { ok: false, aborted: true, message: auto.error.message }
        : { ok: false, message: auto.error.message };
    }

    const first = auto.data.suggestions[0];
    if (!first) {
      return {
        ok: false,
        message: `No GTA match found for "${trimmed}". Try a station, intersection, or landmark.`,
      };
    }

    if (first.coords) {
      return {
        ok: true,
        place: {
          label: first.label,
          placeId: first.placeId,
          coords: first.coords,
        },
      };
    }

    const resolved = await resolvePlace({ placeId: first.placeId, label: first.label }, signal);
    if (!resolved.ok) {
      return resolved.aborted
        ? { ok: false, aborted: true, message: resolved.error.message }
        : { ok: false, message: resolved.error.message };
    }

    return { ok: true, place: resolved.data.place };
  }

  async function executeCompare(
    originRef: PlaceRef,
    destinationRef: PlaceRef,
    privacy?: { originIsGps?: boolean; destinationIsGps?: boolean },
  ) {
    if (isSamePlace(originRef, destinationRef)) {
      setIsEditing(true);
      setInvalidField("destination");
      setFeedback({
        message: "Starting point and destination are the same. Pick a different destination.",
        isError: true,
      });
      destinationInputRef.current?.focus();
      return;
    }

    const seq = cancelInFlightRequest();
    const controller = new AbortController();
    activeAbortRef.current = controller;

    setInvalidField(null);
    setFeedback({ message: null, isError: false });
    setIsResultStale(false);
    setIsEditing(false);
    setView({ status: "loading" });

    const result = await compareTrip(
      {
        origin: originRef,
        destination: destinationRef,
      },
      controller.signal,
    );

    if (controller.signal.aborted || seq !== requestSeqRef.current) {
      return;
    }

    if (!result.ok) {
      if (result.aborted) {
        return;
      }
      const settled = lastSettledResponseRef.current;
      if (settled) {
        // Refresh failure must not destroy the result on screen (flaky
        // subway Wi-Fi): restore it and surface a notice instead.
        setRefreshFailed(true);
        setView(settled);
      } else {
        setView({ status: "error", error: result.error });
      }
      return;
    }
    setRefreshFailed(false);

    const response = result.data;
    const receivedAtMs = Date.now();
    const isDegraded = response.degradedNotices.length > 0 || response.recommendation.degradedData;
    const nextView = {
      status: isDegraded ? ("degraded" as const) : ("result" as const),
      response,
      receivedAtMs,
    };

    lastSettledResponseRef.current = nextView;
    setView(nextView);

    const updatedRecents = saveRecentTrip(response.origin, response.destination, privacy);
    setRecentTrips(updatedRecents);
  }

  async function submitWithFields(originField: FieldState, destField: FieldState) {
    setInvalidField(null);

    const originText = originField.text.trim();
    const destText = destField.text.trim();

    if (!originText) {
      setInvalidField("origin");
      setFeedback({
        message: "Enter a starting address, station, or tap the location button.",
        isError: true,
      });
      originInputRef.current?.focus();
      return;
    }

    if (!destText) {
      setInvalidField("destination");
      setFeedback({
        message: "Enter a destination to compare walking, transit, and driving.",
        isError: true,
      });
      destinationInputRef.current?.focus();
      return;
    }

    if (originText.toLowerCase() === destText.toLowerCase()) {
      setInvalidField("destination");
      setFeedback({
        message: "Starting point and destination are the same. Pick a different destination.",
        isError: true,
      });
      destinationInputRef.current?.focus();
      return;
    }

    const seq = cancelInFlightRequest();
    const controller = new AbortController();
    activeAbortRef.current = controller;
    setIsResultStale(false);
    setIsEditing(false);
    setView({ status: "loading" });

    const resolvedOrigin = await resolveTextIfNeeded(originField, controller.signal);
    if (controller.signal.aborted || seq !== requestSeqRef.current) {
      return;
    }
    if (!resolvedOrigin.ok) {
      if (resolvedOrigin.aborted) {
        return;
      }
      setIsEditing(true);
      setView({ status: "idle" });
      setInvalidField("origin");
      setFeedback({ message: resolvedOrigin.message, isError: true });
      originInputRef.current?.focus();
      return;
    }

    const resolvedDest = await resolveTextIfNeeded(destField, controller.signal);
    if (controller.signal.aborted || seq !== requestSeqRef.current) {
      return;
    }
    if (!resolvedDest.ok) {
      if (resolvedDest.aborted) {
        return;
      }
      setIsEditing(true);
      setView({ status: "idle" });
      setInvalidField("destination");
      setFeedback({ message: resolvedDest.message, isError: true });
      destinationInputRef.current?.focus();
      return;
    }

    setOrigin({
      text: resolvedOrigin.place.label,
      place: resolvedOrigin.place,
      isGps: originField.isGps,
    });
    setDestination({
      text: resolvedDest.place.label,
      place: resolvedDest.place,
      isGps: destField.isGps,
    });

    await executeCompare(resolvedOrigin.place, resolvedDest.place, {
      originIsGps: originField.isGps,
      destinationIsGps: destField.isGps,
    });
  }

  function handleDestinationSelect(place: PlaceRef) {
    const nextDest: FieldState = { text: place.label, place, isGps: false };
    setDestination(nextDest);
    setInvalidField(null);

    // Uber-style 1-tap auto-submit when a valid origin is already present.
    if (origin.place) {
      void executeCompare(origin.place, place, {
        originIsGps: origin.isGps,
        destinationIsGps: false,
      });
    } else if (origin.text.trim().length >= 2) {
      void submitWithFields(origin, nextDest);
    } else {
      originInputRef.current?.focus();
    }
  }

  function handleSelectScenario(scenario: QuickScenario) {
    setOrigin({ text: scenario.origin.label, place: scenario.origin, isGps: false });
    setDestination({ text: scenario.destination.label, place: scenario.destination, isGps: false });
    void executeCompare(scenario.origin, scenario.destination, {
      originIsGps: false,
      destinationIsGps: false,
    });
  }

  function handleSelectRecentTrip(trip: RecentTrip) {
    setOrigin({ text: trip.origin.label, place: trip.origin, isGps: false });
    setDestination({ text: trip.destination.label, place: trip.destination, isGps: false });
    void executeCompare(trip.origin, trip.destination, {
      originIsGps: false,
      destinationIsGps: false,
    });
  }

  function handleClearRecentTrips() {
    clearRecentTrips();
    setRecentTrips([]);
  }

  function handleSwap() {
    setOrigin(destination);
    setDestination(origin);
    setInvalidField(null);
    setFeedback({ message: null, isError: false });
    if (origin.place && destination.place) {
      void executeCompare(destination.place, origin.place, {
        originIsGps: destination.isGps,
        destinationIsGps: origin.isGps,
      });
    }
  }

  async function handleShareTrip() {
    if (!origin.place || !destination.place) return;
    if (origin.isGps || destination.isGps) {
      setShareFeedback("Share link unavailable for current-location trips (privacy).");
      return;
    }
    const encode = (place: PlaceRef) =>
      `${place.label},${place.coords.lat.toFixed(5)},${place.coords.lng.toFixed(5)}`;
    const url = `${window.location.origin}${window.location.pathname}?o=${encodeURIComponent(encode(origin.place))}&d=${encodeURIComponent(encode(destination.place))}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: "Walk-or-Wait trip", url });
        setShareFeedback(null);
      } else {
        await navigator.clipboard.writeText(url);
        setShareFeedback("Trip link copied.");
      }
    } catch {
      setShareFeedback(null);
    }
  }

  function handleOpenEdit() {
    cancelInFlightRequest();
    if (view.status === "loading") {
      setView(lastSettledResponseRef.current ?? { status: "idle" });
    }
    setIsEditing(true);
    window.setTimeout(() => {
      destinationInputRef.current?.focus();
    }, 0);
  }

  function handleCancelLoading() {
    cancelInFlightRequest();
    setIsEditing(true);
    setView(lastSettledResponseRef.current ?? { status: "idle" });
    window.setTimeout(() => {
      destinationInputRef.current?.focus();
    }, 0);
  }

  function handleRefresh() {
    if (origin.place && destination.place) {
      void executeCompare(origin.place, destination.place, {
        originIsGps: origin.isGps,
        destinationIsGps: destination.isGps,
      });
    } else {
      void submitWithFields(origin, destination);
    }
  }

  const sortedEstimates = activeResponse
    ? sortEstimatesForDisplay(
        activeResponse.estimates,
        activeResponse.recommendation.recommendedMode,
      )
    : [];

  const showSearchForm = view.status === "idle" || isEditing;

  return (
    <div className="flex min-h-[100dvh] flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-2 focus:z-50 focus:inline-flex focus:min-h-[44px] focus:items-center focus:rounded-lg focus:px-3 focus:py-2 focus:text-sm focus:font-semibold"
        style={{
          backgroundColor: "var(--color-accent)",
          color: "var(--color-accent-ink)",
        }}
      >
        Skip to main content
      </a>

      <Header theme={theme} onToggleTheme={handleToggleTheme} />

      <main
        id="main-content"
        className="mx-auto flex w-full max-w-[38rem] flex-1 flex-col gap-3.5 px-4 pb-8 pt-4"
      >
        {showSearchForm ? (
          <TripSearch
            origin={origin}
            destination={destination}
            recentTrips={recentTrips}
            isLoading={view.status === "loading"}
            showQuickScenarios={view.status === "idle"}
            showCancelEdit={view.status !== "idle"}
            feedbackMessage={feedback.message}
            feedbackIsError={feedback.isError}
            invalidField={invalidField}
            originInputRef={originInputRef}
            destinationInputRef={destinationInputRef}
            onOriginTextChange={(text) => {
              setOrigin({ text, place: null, isGps: false });
              setInvalidField(null);
            }}
            onDestinationTextChange={(text) => {
              setDestination({ text, place: null, isGps: false });
              setInvalidField(null);
            }}
            onOriginSelect={(place) => {
              setOrigin({ text: place.label, place, isGps: false });
              setInvalidField(null);
              if (destination.place) {
                void executeCompare(place, destination.place, {
                  originIsGps: false,
                  destinationIsGps: destination.isGps,
                });
              } else if (destination.text.trim().length >= 2) {
                void submitWithFields({ text: place.label, place, isGps: false }, destination);
              } else {
                destinationInputRef.current?.focus();
              }
            }}
            onDestinationSelect={handleDestinationSelect}
            onSwap={handleSwap}
            onSubmit={() => void submitWithFields(origin, destination)}
            onCancelEdit={() => {
              const settled = lastSettledResponseRef.current;
              if (settled) {
                setOrigin({
                  text: settled.response.origin.label,
                  place: settled.response.origin,
                  isGps: origin.isGps && settled.response.origin.label === "Current location",
                });
                setDestination({
                  text: settled.response.destination.label,
                  place: settled.response.destination,
                  isGps: false,
                });
              }
              setIsEditing(false);
            }}
            onSelectScenario={handleSelectScenario}
            onSelectRecentTrip={handleSelectRecentTrip}
            onClearRecentTrips={handleClearRecentTrips}
            onLocationResolved={(place) => {
              setOrigin({ text: place.label, place, isGps: true });
              setInvalidField(null);
              setFeedback({
                message: "Starting point set to current location.",
                isError: false,
              });
              if (destination.place) {
                void executeCompare(place, destination.place, {
                  originIsGps: true,
                  destinationIsGps: destination.isGps,
                });
              }
            }}
            onLocationFeedback={(message, isError) => {
              setInvalidField(isError ? "origin" : null);
              setFeedback({ message, isError });
            }}
          />
        ) : (
          <>
            <h1 className="sr-only">Trip comparison results</h1>
            <TripSummaryBar
              originLabel={activeResponse?.origin.label ?? origin.text}
              destinationLabel={activeResponse?.destination.label ?? destination.text}
              isLoading={view.status === "loading"}
              onEdit={handleOpenEdit}
              onRefresh={handleRefresh}
              onShare={() => void handleShareTrip()}
            />
            {shareFeedback ? (
              <p role="status" className="m-0 px-1 text-sm" style={{ color: "var(--color-ink-2)" }}>
                {shareFeedback}
              </p>
            ) : null}
          </>
        )}

        {view.status !== "idle" ? (
          <section
            aria-live="polite"
            aria-busy={view.status === "loading"}
            data-state={view.status}
            className="flex flex-col gap-3"
          >
            {view.status === "loading" ? <LoadingSkeleton onCancel={handleCancelLoading} /> : null}

            {view.status === "error" ? (
              <ErrorPanel error={view.error} onRetry={handleRefresh} onEditTrip={handleOpenEdit} />
            ) : null}

            {activeResponse ? (
              <>
                <StatusNotice
                  demoMode={activeResponse.demoMode}
                  degradedNotices={[
                    ...(refreshFailed ? ["Refresh failed — showing the previous times."] : []),
                    ...activeResponse.degradedNotices,
                  ]}
                  isStale={isResultStale}
                  liveTtcStatus={activeResponse.liveTtcStatus}
                />

                <VerdictCard
                  recommendation={activeResponse.recommendation}
                  generatedAt={activeResponse.departureTime}
                  demoMode={activeResponse.demoMode}
                />

                <ul aria-label="Travel options" className="m-0 flex list-none flex-col gap-2.5 p-0">
                  {sortedEstimates.map((estimate) => {
                    const score = activeResponse.recommendation.scores.find(
                      (item) => item.mode === estimate.mode,
                    );
                    return (
                      <ModeCard
                        key={estimate.mode}
                        estimate={estimate}
                        score={score}
                        recommended={
                          activeResponse.recommendation.recommendedMode === estimate.mode
                        }
                        generatedAt={activeResponse.departureTime}
                      />
                    );
                  })}
                </ul>
              </>
            ) : null}
          </section>
        ) : null}
      </main>

      <AttributionFooter attributions={activeResponse?.attributions ?? []} />
    </div>
  );
}
