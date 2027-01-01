import { ChevronDown } from "lucide-react";
import type { ComparePreferences } from "../../shared/types.ts";

interface Props {
  value: ComparePreferences;
  onChange: (value: ComparePreferences) => void;
  leaveIn: number;
  onLeaveIn: (minutes: number) => void;
  disabled?: boolean;
}

const DEPARTURES = [0, 15, 30, 60, 120];

function clockAfter(minutes: number): string {
  return new Date(Date.now() + minutes * 60_000).toLocaleTimeString("en-CA", {
    timeZone: "America/Toronto",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function TripPreferences({ value, onChange, leaveIn, onLeaveIn, disabled }: Props) {
  const setCount = Object.keys(value).length;
  const driveOff = value.includeDrive === false;
  const priceReady =
    value.transitCostCad !== undefined && (driveOff || value.driveCostCad !== undefined);
  const numeric = (
    key: "parkingBufferMinutes" | "maxComfortableWalkMinutes" | "transitCostCad" | "driveCostCad",
    label: string,
    placeholder: string,
    max: number,
    step: number,
    opts: { min?: number; disabled?: boolean; decimal?: boolean } = {},
  ) => (
    <label key={key} className={`grid gap-1 ${opts.disabled ? "opacity-50" : ""}`}>
      <span className="font-medium" style={{ color: "var(--color-ink-2)" }}>
        {label}
      </span>
      <input
        className="wow-input min-h-[44px] w-full rounded-xl px-3 text-base"
        type="number"
        inputMode={opts.decimal ? "decimal" : "numeric"}
        min={opts.min ?? 0}
        max={max}
        step={step}
        placeholder={placeholder}
        disabled={disabled || opts.disabled}
        value={value[key] ?? ""}
        onChange={(e) => {
          const next = { ...value };
          if (e.target.value === "") delete next[key];
          else next[key] = e.target.valueAsNumber;
          onChange(next);
        }}
      />
    </label>
  );
  const chipStyle = (active: boolean) =>
    active
      ? {
          backgroundColor: "var(--color-accent)",
          color: "var(--color-accent-ink)",
          borderColor: "var(--color-accent)",
        }
      : undefined;

  return (
    <div className="flex flex-col gap-3">
      <fieldset className="m-0 border-0 p-0" disabled={disabled}>
        <legend className="mb-1.5 text-sm font-medium" style={{ color: "var(--color-ink-2)" }}>
          Departure
        </legend>
        <div className="flex flex-wrap gap-2">
          {DEPARTURES.map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={leaveIn === n}
              onClick={() => onLeaveIn(n)}
              className="wow-chip inline-flex min-h-[44px] cursor-pointer items-center rounded-full px-3.5 py-2 text-sm font-medium"
              style={chipStyle(leaveIn === n)}
            >
              {n === 0 ? "Leave now" : `+${n} min · ${clockAfter(n)}`}
            </button>
          ))}
        </div>
      </fieldset>

      <details
        className="wow-details rounded-xl border px-4"
        style={{ borderColor: "var(--color-rule)" }}
      >
        <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-2 py-2 font-semibold">
          <span>Costs, walking &amp; driving</span>
          <span
            className="inline-flex items-center gap-1 text-sm font-normal"
            style={{ color: "var(--color-muted)" }}
          >
            {setCount ? `${setCount} set` : "Defaults"}
            <ChevronDown className="wow-chevron h-4 w-4" aria-hidden="true" />
          </span>
        </summary>
        <div className="grid gap-4 pb-4 pt-1 text-sm sm:grid-cols-2">
          <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 sm:col-span-2">
            <input
              type="checkbox"
              className="wow-checkbox h-5 w-5 shrink-0"
              checked={!driveOff}
              disabled={disabled}
              onChange={(e) => onChange({ ...value, includeDrive: e.target.checked })}
            />
            <span className="font-medium">Include driving</span>
          </label>
          {numeric("maxComfortableWalkMinutes", "Comfortable walk (min)", "25 (default)", 90, 1, {
            min: 5,
          })}
          <label className="grid gap-1">
            <span className="font-medium" style={{ color: "var(--color-ink-2)" }}>
              Weather
            </span>
            <select
              className="wow-input min-h-[44px] w-full rounded-xl px-3 text-base"
              value={value.weatherWalkingWeight ?? 0}
              disabled={disabled}
              onChange={(e) => onChange({ ...value, weatherWalkingWeight: Number(e.target.value) })}
            >
              <option value={0}>No adjustment</option>
              <option value={0.5}>Prefer less walking</option>
              <option value={1}>Strongly prefer less walking</option>
            </select>
          </label>
          {numeric("parkingBufferMinutes", "Parking time (min)", "5 (default)", 30, 1, {
            disabled: driveOff,
          })}
          {numeric("transitCostCad", "Transit fare (CAD $)", "Not set", 500, 0.01, {
            decimal: true,
          })}
          {numeric("driveCostCad", "Driving cost incl. parking (CAD $)", "Not set", 500, 0.01, {
            decimal: true,
            disabled: driveOff,
          })}
          <fieldset className="m-0 border-0 p-0" disabled={disabled || !priceReady}>
            <legend className="mb-1.5 font-medium" style={{ color: "var(--color-ink-2)" }}>
              Price vs. time
            </legend>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  ["Fastest", 0],
                  ["Balanced", 0.5],
                  ["Cheapest", 2],
                ] as const
              ).map(([label, mins]) => (
                <button
                  key={label}
                  type="button"
                  aria-pressed={(value.minutesPerDollar ?? 0) === mins}
                  onClick={() => onChange({ ...value, minutesPerDollar: mins })}
                  className="wow-chip inline-flex min-h-[44px] cursor-pointer items-center rounded-full px-3.5 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50"
                  style={chipStyle((value.minutesPerDollar ?? 0) === mins)}
                >
                  {label}
                </button>
              ))}
            </div>
            {!priceReady ? (
              <p className="m-0 mt-1.5 text-xs" style={{ color: "var(--color-muted)" }}>
                Enter the fare{driveOff ? "" : " and driving cost"} above to weight price against
                time.
              </p>
            ) : null}
          </fieldset>
          <p
            className="m-0 text-xs leading-relaxed sm:col-span-2"
            style={{ color: "var(--color-muted)" }}
          >
            Costs and weather are your inputs, not live fares or forecasts. They affect the ranking,
            not the arrival clock.
          </p>
          {setCount > 0 || leaveIn > 0 ? (
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                onChange({});
                onLeaveIn(0);
              }}
              className="wow-btn-quiet inline-flex min-h-[44px] cursor-pointer items-center justify-center rounded-lg px-3 text-sm font-medium sm:col-span-2"
            >
              Reset to defaults
            </button>
          ) : null}
        </div>
      </details>
    </div>
  );
}
