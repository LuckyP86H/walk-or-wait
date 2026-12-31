import { Link2, RefreshCw } from "lucide-react";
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

const PREFS_KEY = "walk-or-wait-prefs";
const RECENTS_KEY = "walk-or-wait-recents";
interface RecentTrip {
  origin: PlaceRef;
  destination: PlaceRef;
}
function loadJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}
function placeFromUrl(prefix: string, params: URLSearchParams): PlaceRef | null {
  const label = params.get(`${prefix}label`);
  const lat = Number(params.get(`${prefix}lat`));
  const lng = Number(params.get(`${prefix}lng`));
  return label && Number.isFinite(lat) && Number.isFinite(lng)
    ? { label, coords: { lat, lng } }
    : null;
}

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(() => getInitialTheme());
  const [origin, setOrigin] = useState<FieldState>({ text: "", place: null });
  const [destination, setDestination] = useState<FieldState>({ text: "", place: null });
  const [activeScenarioId, setActiveScenarioId] = useState<string | null>(null);
  const [preferences, setPreferences] = useState<ComparePreferences>(() => {
    const saved = loadJson<{ preferences: ComparePreferences }>(PREFS_KEY);
    const parsed = saved ? comparePreferencesSchema.safeParse(saved.preferences) : null;
    return parsed?.success ? parsed.data : {};
  });
  const [leaveIn, setLeaveIn] = useState(
    () => loadJson<{ leaveIn: number }>(PREFS_KEY)?.leaveIn ?? 0,
  );
  const [stale, setStale] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [recents, setRecents] = useState<RecentTrip[]>(
    () => loadJson<RecentTrip[]>(RECENTS_KEY) ?? [],
  );
  const [feedback, setFeedback] = useState<{ message: string; isError: boolean }>({
    message: "Enter any two locations in the Greater Toronto Area.",
    isError: false,
  });
  const [invalidField, setInvalidField] = useState<"origin" | "destination" | null>(null);
  const [view, setView] = useState<AppViewState>({ status: "idle" });

  const originInputRef = useRef<HTMLInputElement | null>(null);
  const destinationInputRef = useRef<HTMLInputElement | null>(null);
  const activeAbortRef = useRef<AbortController | null>(null);
  const resultsRef = useRef<HTMLElement | null>(null);
  const lastAnnouncedRef = useRef<string>("");

  useEffect(() => {
    applyTheme(theme, false);
  }, [theme]);

  useEffect(() => {
    return () => {
      activeAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ preferences, leaveIn }));
    } catch {
      /* private mode */
    }
  }, [preferences, leaveIn]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: run once from URL
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const o = placeFromUrl("o", params);
    const d = placeFromUrl("d", params);
    if (o && d) {
      setOrigin({ text: o.label, place: o });
      setDestination({ text: d.label, place: d });
      void executeCompare(o, d);
    }
  }, []);

  useEffect(() => {
    if (view.status !== "result" && view.status !== "degraded" && view.status !== "error") return;
    const key =
      view.status === "error"
        ? (view.error.requestId ?? view.error.message)
        : view.response.generatedAt;
    if (lastAnnouncedRef.current === key) return;
    lastAnnouncedRef.current = key;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    resultsRef.current?.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" });
    document
      .getElementById(view.status === "error" ? "error-heading" : "verdict-heading")
      ?.focus({ preventScroll: true });
  }, [view]);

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

  async function executeCompare(
    originRef: PlaceRef,
    destinationRef: PlaceRef,
    retainResult = false,
  ) {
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
    const hadResponse = retainResult && (view.status === "result" || view.status === "degraded");
    if (hadResponse) setRefreshing(true);
    else setView({ status: "loading" });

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

    setRefreshing(false);
    if (!result.ok) {
      if (hadResponse) {
        setStale(true);
        setFeedback({
          message: `Refresh failed: ${result.error.message} Showing the previous result.`,
          isError: true,
        });
      } else {
        setView({ status: "error", error: result.error });
      }
      return;
    }
    setStale(false);

    const response = result.data;
    const isDegraded = response.degradedNotices.length > 0 || response.recommendation.degradedData;

    setView({
      status: isDegraded ? "degraded" : "result",
      response,
    });
    setRecents((prev) => {
      const next = [
        { origin: originRef, destination: destinationRef },
        ...prev.filter(
          (x) => x.origin.label !== originRef.label || x.destination.label !== destinationRef.label,
        ),
      ].slice(0, 5);
      try {
        localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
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

    const [resolvedOrigin, resolvedDest] = await Promise.all([
      resolveTextIfNeeded(origin, controller.signal),
      resolveTextIfNeeded(destination, controller.signal),
    ]);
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

    if (!resolvedDest.ok) {
      setView({ status: "idle" });
      setInvalidField("destination");
      setFeedback({ message: resolvedDest.message, isError: true });
      destinationInputRef.current?.focus();
      return;
    }

    if (
      Math.abs(resolvedOrigin.place.coords.lat - resolvedDest.place.coords.lat) < 0.0005 &&
      Math.abs(resolvedOrigin.place.coords.lng - resolvedDest.place.coords.lng) < 0.0005
    ) {
      setView({ status: "idle" });
      setInvalidField("destination");
      setFeedback({
        message: "Those look like the same place. Choose a different destination.",
        isError: true,
      });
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
    setRefreshing(false);
    if (view.status === "result" || view.status === "degraded") setStale(true);
    else setView({ status: "idle" });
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
      void executeCompare(origin.place, destination.place, true);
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

  const winnerEstimate = activeResponse?.estimates.find(
    (e) => e.mode === activeResponse.recommendation.recommendedMode,
  );
  const torontoClock = (iso: string) =>
    new Date(iso).toLocaleTimeString("en-CA", {
      timeZone: "America/Toronto",
      hour: "numeric",
      minute: "2-digit",
    });
  const actionLine =
    activeResponse && winnerEstimate?.doorToDoorMinutes
      ? `Leave ${torontoClock(activeResponse.departureTime)} · Arrives ${torontoClock(new Date(Date.parse(activeResponse.departureTime) + winnerEstimate.doorToDoorMinutes * 60_000).toISOString())} Toronto`
      : undefined;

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

      <main className="mx-auto flex w-full max-w-[42.5rem] flex-1 flex-col gap-4 px-4 pb-10 pt-4">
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
            disabled={view.status === "loading" || refreshing}
            value={preferences}
            onChange={(next) => {
              clearStaleResult();
              setPreferences(next);
            }}
            leaveIn={leaveIn}
            onLeaveIn={(next) => {
              clearStaleResult();
              setLeaveIn(next);
            }}
          />
        </TripSearch>

        {recents.length > 0 && !activeResponse ? (
          <div className="flex flex-col gap-2">
            <h2 className="m-0 text-sm font-medium" style={{ color: "var(--color-ink-2)" }}>
              Recent trips
            </h2>
            <div className="wow-scroll-row -mx-4 flex gap-2 overflow-x-auto px-4 pb-1">
              {recents.map((trip) => (
                <button
                  key={`${trip.origin.label}-${trip.destination.label}`}
                  type="button"
                  className="wow-chip inline-flex min-h-[44px] shrink-0 cursor-pointer items-center whitespace-nowrap rounded-full px-3.5 py-2 text-sm font-medium"
                  onClick={() => {
                    setOrigin({ text: trip.origin.label, place: trip.origin });
                    setDestination({ text: trip.destination.label, place: trip.destination });
                    void executeCompare(trip.origin, trip.destination);
                  }}
                >
                  {trip.origin.label.split(",")[0]} → {trip.destination.label.split(",")[0]}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <section
          ref={resultsRef}
          aria-busy={view.status === "loading" || refreshing}
          data-state={view.status}
          className="flex scroll-mt-[64px] flex-col gap-4 border-t pt-6"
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

          <p className="sr-only" role="status">
            {activeResponse
              ? `Recommendation: ${activeResponse.recommendation.headline}. ${actionLine ?? ""}`
              : ""}
          </p>
          {activeResponse ? (
            <>
              {stale || refreshing ? (
                <div
                  role="status"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-sm"
                  style={{
                    borderColor: "var(--color-warn-border)",
                    backgroundColor: "var(--color-warn-bg)",
                    color: "var(--color-warn-ink)",
                  }}
                >
                  <span>
                    {refreshing
                      ? "Refreshing times…"
                      : "Trip changed — this result is for the previous trip."}
                  </span>
                  {!refreshing ? (
                    <button
                      type="button"
                      onClick={handleRefresh}
                      className="wow-btn-secondary inline-flex min-h-[44px] cursor-pointer items-center rounded-lg px-3 font-medium"
                    >
                      Compare again
                    </button>
                  ) : null}
                </div>
              ) : null}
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
                actionLine={actionLine}
              />
              <div className="wow-scroll-row -mx-4 flex gap-2 overflow-x-auto px-4">
                {sortedEstimates.map((e) => (
                  <a
                    key={e.mode}
                    href={`#mode-${e.mode}`}
                    className="wow-chip inline-flex min-h-[44px] shrink-0 items-center whitespace-nowrap rounded-full px-3.5 py-2 text-sm font-medium no-underline"
                  >
                    {e.mode === "transit" ? "Transit" : e.mode[0]?.toUpperCase() + e.mode.slice(1)}{" "}
                    {e.doorToDoorMinutes ? `${Math.round(e.doorToDoorMinutes)} min` : "—"}
                  </a>
                ))}
              </div>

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
                      deltaMinutes={
                        winnerEstimate?.doorToDoorMinutes && estimate.doorToDoorMinutes
                          ? estimate.doorToDoorMinutes - winnerEstimate.doorToDoorMinutes
                          : null
                      }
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
                    const params = new URLSearchParams({
                      olabel: activeResponse.origin.label,
                      olat: String(activeResponse.origin.coords.lat),
                      olng: String(activeResponse.origin.coords.lng),
                      dlabel: activeResponse.destination.label,
                      dlat: String(activeResponse.destination.coords.lat),
                      dlng: String(activeResponse.destination.coords.lng),
                    });
                    void navigator.clipboard
                      ?.writeText(`${window.location.origin}${window.location.pathname}?${params}`)
                      .then(() => {
                        setCopied(true);
                        window.setTimeout(() => setCopied(false), 2000);
                      });
                  }}
                  className="wow-btn-secondary inline-flex min-h-[44px] cursor-pointer items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2 text-sm font-medium"
                >
                  <Link2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{copied ? "Link copied" : "Copy trip link"}</span>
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
