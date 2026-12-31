import { RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { comparePreferencesSchema } from "../shared/schemas.ts";
import type {
  ApiError,
  ComparePreferences,
  CompareResponse,
  ModeEstimate,
  PlaceRef,
} from "../shared/types.ts";
import { compareTrip, fetchAutocomplete, resolvePlace } from "./api.ts";
import { Header } from "./components/Header.tsx";
import { ModeCard } from "./components/ModeCard.tsx";
import {
  AttributionFooter,
  DegradedBanner,
  DemoModeBanner,
  ErrorPanel,
  IdlePrompt,
  LoadingSkeleton,
} from "./components/StatusStates.tsx";
import { TripPreferences } from "./components/TripPreferences.tsx";
import { TripSearch } from "./components/TripSearch.tsx";
import { VerdictCard } from "./components/VerdictCard.tsx";
import type { QuickScenario } from "./scenarios.ts";
import { applyTheme, getInitialTheme, nextTheme, type ThemeMode } from "./theme.ts";

interface FieldState {
  text: string;
  place: PlaceRef | null;
}

type AppViewState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "result"; response: CompareResponse }
  | { status: "degraded"; response: CompareResponse }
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

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => getInitialTheme());
  const [origin, setOrigin] = useState<FieldState>({ text: "", place: null });
  const [destination, setDestination] = useState<FieldState>({ text: "", place: null });
  const [activeScenarioId, setActiveScenarioId] = useState<string | null>(null);
  const [preferences, setPreferences] = useState<ComparePreferences>({});
  const [leaveIn, setLeaveIn] = useState(0);
  const [feedback, setFeedback] = useState<{ message: string; isError: boolean }>({
    message: "Enter any two locations in the Greater Toronto Area.",
    isError: false,
  });
  const [invalidField, setInvalidField] = useState<"origin" | "destination" | null>(null);
  const [view, setView] = useState<AppViewState>({ status: "idle" });

  const originInputRef = useRef<HTMLInputElement | null>(null);
  const destinationInputRef = useRef<HTMLInputElement | null>(null);
  const activeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    applyTheme(theme, false);
  }, [theme]);

  useEffect(() => {
    return () => {
      activeAbortRef.current?.abort();
    };
  }, []);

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
  ): Promise<{ ok: true; place: PlaceRef } | { ok: false; message: string }> {
    if (field.place && field.place.label.trim() === field.text.trim()) {
      return { ok: true, place: field.place };
    }

    const trimmed = field.text.trim();
    if (trimmed.length < 2) {
      return { ok: false, message: "Enter a starting point and destination in the GTA." };
    }

    const auto = await fetchAutocomplete({ query: trimmed }, signal);
    if (!auto.ok) {
      return { ok: false, message: auto.error.message };
    }

    const first = auto.data.suggestions[0];
    if (!first) {
      return {
        ok: false,
        message: `No Greater Toronto Area match found for "${trimmed}". Try a station, intersection, or landmark.`,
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
      return { ok: false, message: resolved.error.message };
    }

    return { ok: true, place: resolved.data.place };
  }

  async function executeCompare(originRef: PlaceRef, destinationRef: PlaceRef) {
    activeAbortRef.current?.abort();
    const valid = comparePreferencesSchema.safeParse(preferences);
    if (!valid.success) {
      const issue = valid.error.issues[0];
      setFeedback({
        isError: true,
        message: `Trip preferences: ${issue?.path.join(".") ?? ""} ${issue?.message ?? "Invalid value"}`,
      });
      setView({ status: "idle" });
      return;
    }
    const controller = new AbortController();
    activeAbortRef.current = controller;

    setInvalidField(null);
    setView({ status: "loading" });

    const result = await compareTrip(
      {
        origin: originRef,
        destination: destinationRef,
        preferences,
        ...(leaveIn
          ? { departureTime: new Date(Date.now() + leaveIn * 60_000).toISOString() }
          : {}),
      },
      controller.signal,
    );

    if (controller.signal.aborted) {
      return;
    }

    if (!result.ok) {
      setView({ status: "error", error: result.error });
      return;
    }

    const response = result.data;
    const isDegraded = response.degradedNotices.length > 0 || response.recommendation.degradedData;

    setView({
      status: isDegraded ? "degraded" : "result",
      response,
    });
  }

  async function handleSubmit() {
    setInvalidField(null);

    const originText = origin.text.trim();
    const destText = destination.text.trim();

    if (!originText) {
      setInvalidField("origin");
      setFeedback({
        message: "Enter a starting address, station, or tap Use current location.",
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
        message: "Starting point and destination are the same. Choose a different destination.",
        isError: true,
      });
      destinationInputRef.current?.focus();
      return;
    }

    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;
    setView({ status: "loading" });

    const resolvedOrigin = await resolveTextIfNeeded(origin, controller.signal);
    if (controller.signal.aborted) {
      return;
    }
    if (!resolvedOrigin.ok) {
      setView({ status: "idle" });
      setInvalidField("origin");
      setFeedback({ message: resolvedOrigin.message, isError: true });
      originInputRef.current?.focus();
      return;
    }

    const resolvedDest = await resolveTextIfNeeded(destination, controller.signal);
    if (controller.signal.aborted) {
      return;
    }
    if (!resolvedDest.ok) {
      setView({ status: "idle" });
      setInvalidField("destination");
      setFeedback({ message: resolvedDest.message, isError: true });
      destinationInputRef.current?.focus();
      return;
    }

    setOrigin({ text: resolvedOrigin.place.label, place: resolvedOrigin.place });
    setDestination({ text: resolvedDest.place.label, place: resolvedDest.place });
    setFeedback({
      message: "Enter any two locations in the Greater Toronto Area.",
      isError: false,
    });

    await executeCompare(resolvedOrigin.place, resolvedDest.place);
  }

  function handleSelectScenario(scenario: QuickScenario) {
    setOrigin({ text: scenario.origin.label, place: scenario.origin });
    setDestination({ text: scenario.destination.label, place: scenario.destination });
    setActiveScenarioId(scenario.id);
    setInvalidField(null);
    setFeedback({ message: `Loaded example: ${scenario.label}.`, isError: false });
    void executeCompare(scenario.origin, scenario.destination);
  }

  function clearStaleResult() {
    activeAbortRef.current?.abort();
    setView({ status: "idle" });
  }

  function handleSwap() {
    clearStaleResult();
    setOrigin(destination);
    setDestination(origin);
    setActiveScenarioId(null);
    setInvalidField(null);
    setFeedback({ message: "Swapped starting point and destination.", isError: false });
  }

  function handleCancelLoading() {
    activeAbortRef.current?.abort();
    setView({ status: "idle" });
    destinationInputRef.current?.focus();
  }

  function handleRefresh() {
    if (origin.place && destination.place) {
      void executeCompare(origin.place, destination.place);
    } else {
      void handleSubmit();
    }
  }

  const activeResponse =
    view.status === "result" || view.status === "degraded" ? view.response : null;

  const sortedEstimates = activeResponse
    ? sortEstimatesForDisplay(
        activeResponse.estimates,
        activeResponse.recommendation.recommendedMode,
      )
    : [];

  return (
    <div className="flex min-h-[100dvh] flex-col">
      <a
        href="#planner-heading"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-2 focus:z-50 focus:inline-flex focus:min-h-[44px] focus:items-center focus:rounded-lg focus:px-3 focus:py-2 focus:text-sm focus:font-semibold"
        style={{
          backgroundColor: "var(--color-accent)",
          color: "var(--color-accent-ink)",
        }}
      >
        Skip to trip planner
      </a>

      <Header theme={theme} onToggleTheme={handleToggleTheme} />

      <main className="mx-auto flex w-full max-w-[42.5rem] flex-1 flex-col gap-6 px-4 pb-10 pt-6">
        <TripSearch
          origin={origin}
          destination={destination}
          activeScenarioId={activeScenarioId}
          isLoading={view.status === "loading"}
          feedbackMessage={feedback.message}
          feedbackIsError={feedback.isError}
          invalidField={invalidField}
          originInputRef={originInputRef}
          destinationInputRef={destinationInputRef}
          onOriginTextChange={(text) => {
            clearStaleResult();
            setOrigin({ text, place: null });
            setActiveScenarioId(null);
            setInvalidField(null);
          }}
          onDestinationTextChange={(text) => {
            clearStaleResult();
            setDestination({ text, place: null });
            setActiveScenarioId(null);
            setInvalidField(null);
          }}
          onOriginSelect={(place) => {
            clearStaleResult();
            setOrigin({ text: place.label, place });
            setActiveScenarioId(null);
            setInvalidField(null);
          }}
          onDestinationSelect={(place) => {
            clearStaleResult();
            setDestination({ text: place.label, place });
            setActiveScenarioId(null);
            setInvalidField(null);
          }}
          onSwap={handleSwap}
          onSubmit={() => void handleSubmit()}
          onSelectScenario={handleSelectScenario}
          onLocationResolved={(place) => {
            clearStaleResult();
            setOrigin({ text: place.label, place });
            setActiveScenarioId(null);
            setInvalidField(null);
            setFeedback({
              message: "Starting point set to your current GTA location.",
              isError: false,
            });
          }}
          onLocationFeedback={(message, isError) => {
            setInvalidField(isError ? "origin" : null);
            setFeedback({ message, isError });
          }}
        >
          <TripPreferences
            value={preferences}
            onChange={(next) => {
              activeAbortRef.current?.abort();
              setPreferences(next);
              setView({ status: "idle" });
            }}
            leaveIn={leaveIn}
            onLeaveIn={(next) => {
              activeAbortRef.current?.abort();
              setLeaveIn(next);
              setView({ status: "idle" });
            }}
          />
        </TripSearch>

        <section
          aria-live="polite"
          aria-busy={view.status === "loading"}
          data-state={view.status}
          className="flex flex-col gap-4 border-t pt-6"
          style={{ borderColor: "var(--color-rule)" }}
        >
          {view.status === "idle" ? <IdlePrompt /> : null}

          {view.status === "loading" ? <LoadingSkeleton onCancel={handleCancelLoading} /> : null}

          {view.status === "error" ? (
            <ErrorPanel
              error={view.error}
              onRetry={handleRefresh}
              onEditTrip={() => destinationInputRef.current?.focus()}
            />
          ) : null}

          {activeResponse ? (
            <>
              {activeResponse.demoMode ? <DemoModeBanner /> : null}

              {activeResponse.degradedNotices.length > 0 ? (
                <DegradedBanner
                  notices={activeResponse.degradedNotices}
                  demoMode={activeResponse.demoMode}
                  onRefresh={handleRefresh}
                  isLoading={false}
                />
              ) : null}

              <VerdictCard
                recommendation={activeResponse.recommendation}
                generatedAt={activeResponse.generatedAt}
                demoMode={activeResponse.demoMode}
              />

              <div className="flex flex-col gap-1">
                <h3 className="m-0 text-base font-bold" style={{ color: "var(--color-ink)" }}>
                  All options for this trip
                </h3>
                <p className="m-0 text-sm" style={{ color: "var(--color-muted)" }}>
                  {activeResponse.origin.label} to {activeResponse.destination.label}
                </p>
              </div>

              <ul className="m-0 flex list-none flex-col gap-3 p-0">
                {sortedEstimates.map((estimate) => {
                  const score = activeResponse.recommendation.scores.find(
                    (item) => item.mode === estimate.mode,
                  );
                  return (
                    <ModeCard
                      key={estimate.mode}
                      estimate={estimate}
                      score={score}
                      recommended={activeResponse.recommendation.recommendedMode === estimate.mode}
                      departureTime={activeResponse.departureTime}
                    />
                  );
                })}
              </ul>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleRefresh}
                  className="wow-btn-secondary inline-flex min-h-[44px] cursor-pointer items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2 text-sm font-medium"
                >
                  <RefreshCw className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Refresh times</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    destinationInputRef.current?.focus();
                    destinationInputRef.current?.select();
                  }}
                  className="wow-btn-quiet inline-flex min-h-[44px] cursor-pointer items-center whitespace-nowrap rounded-xl px-3.5 py-2 text-sm font-medium"
                >
                  Edit trip
                </button>
              </div>
            </>
          ) : null}
        </section>
      </main>

      <AttributionFooter
        attributions={activeResponse?.attributions ?? []}
        demoMode={activeResponse?.demoMode ?? false}
      />
    </div>
  );
}
