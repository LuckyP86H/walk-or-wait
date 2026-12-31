import type { ComparePreferences } from "../../shared/types.ts";

interface Props {
  value: ComparePreferences;
  onChange: (value: ComparePreferences) => void;
  leaveIn: number;
  onLeaveIn: (minutes: number) => void;
}

export function TripPreferences({ value, onChange, leaveIn, onLeaveIn }: Props) {
  const fields = [
    ["parkingBufferMinutes", "Parking time (minutes, default 5)", 30, 1],
    ["maxComfortableWalkMinutes", "Comfortable walk (minutes, default 25)", 90, 1],
    ["transitCostCad", "Transit fare (CAD)", 500, 0.01],
    ["driveCostCad", "Driving cost including parking (CAD)", 500, 0.01],
    ["minutesPerDollar", "Minutes you would travel to save $1 (default 0)", 10, 0.1],
  ] as const;
  return (
    <details className="wow-details">
      <summary className="min-h-[44px] cursor-pointer py-2 font-semibold">
        Departure and trip preferences
      </summary>
      <div className="grid gap-3 py-2 text-sm">
        <label>
          Departure{" "}
          <select value={leaveIn} onChange={(e) => onLeaveIn(Number(e.target.value))}>
            {[0, 15, 30, 60, 120].map((n) => (
              <option key={n} value={n}>
                {n ? `In ${n} minutes` : "Leave now"}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={value.includeDrive !== false}
            onChange={(e) => onChange({ ...value, includeDrive: e.target.checked })}
          />{" "}
          Include driving
        </label>
        {fields.map(([key, label, max, step]) => (
          <label key={key} className="grid gap-1">
            {label}
            <input
              className="min-h-[44px] rounded border px-2"
              type="number"
              min={key === "maxComfortableWalkMinutes" ? 5 : 0}
              max={max}
              step={step}
              value={value[key] ?? ""}
              onChange={(e) => {
                const next = { ...value };
                if (e.target.value === "") delete next[key];
                else next[key] = e.target.valueAsNumber;
                onChange(next);
              }}
            />
          </label>
        ))}
        <label>
          Weather preference{" "}
          <select
            value={value.weatherWalkingWeight ?? 0}
            onChange={(e) => onChange({ ...value, weatherWalkingWeight: Number(e.target.value) })}
          >
            <option value={0}>No adjustment</option>
            <option value={0.5}>Avoid outdoor walking (50% extra weight)</option>
            <option value={1}>Strongly avoid outdoor walking (double weight)</option>
          </select>
        </label>
        <p>
          Costs and weather are your inputs, not live fares or forecasts. Price and comfort affect
          the ranking, not the arrival clock.
        </p>
      </div>
    </details>
  );
}
