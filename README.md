# Walk-or-Wait

A solo side project forked from [`walk-wait/WalkWaitApp`](https://github.com/walk-wait/WalkWaitApp), rebuilt as a clean, mobile-first Greater Toronto Area (GTA) travel decision web app comparing **Walk**, **Public Transit**, and **Drive**.

> **History & Status:** The original 2019 React/Express/MySQL/`binomial-probability` prototype is preserved on the local git tag `legacy-2019` (`521b4fa`). The current codebase on `main` is the **100% TypeScript MVP v1 foundation** (zero `.js`/`.jsx`/`.mjs`/`.cjs` files, enforced by `bun run check:no-js`).

---

## What Is Implemented Now (MVP v1)

- **100% TypeScript Full-Stack Architecture:**
  - **Backend (`src/worker/`):** Cloudflare Workers + Hono API (`GET /api/health`, `GET /api/ttc/status`, `GET /api/transit/status`, `POST /api/places/autocomplete`, `POST /api/places/resolve`, `POST /api/compare`), serving the built SPA via Workers `ASSETS`, with security headers (`X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, `Permissions-Policy`, `Cache-Control: no-store` on `/api/*`, plus strict HTML `Content-Security-Policy` on Worker-served HTML), per-IP rate limiting, in-flight single-flight feed coalescing, and structured JSON logs with zero API keys or user GPS coordinates.
  - **Frontend (`src/web/`, `public/`):** Simplified 2-state (Idle vs. Results) mobile-first Vite + React 19 + Tailwind v4 browser UI (no native app) with **Light and Dark themes** (WCAG AA contrast, OS preference + `localStorage` toggle, no 3rd eye-protection theme), guest-first zero-login flow, GPS origin with full manual GTA combobox fallback, Uber-style 1-tap auto-submit on destination pick, privacy-safe `localStorage` Recent Trips (max 3 named trips; never saves `"Current location"` / GPS coordinates), `AbortController` race cancellation, a >3 min stale-tab freshness guard folded into the single compact status strip, a collapsed `TripSummaryBar` (`Origin → Destination`, Edit, Refresh) bringing results above the fold on 375px mobile, compact map-free mode cards with expandable `Details`, zero-JS PWA manifest/icon (`/manifest.webmanifest`, `/icon.svg`), and required Google Maps + TTC + YRT/VIVA attributions.
  - **Shared Contracts & Grounded Decision Engine (`src/shared/`):** Strict TypeScript types, Zod request/GTA-bounds validation, and a pure **deterministic generalized-time scorer** (`src/shared/decision.ts`) producing repeatable rankings, honest uncertainty ranges (`min–max min`), explicit `dataBasis` (`live` | `mixed` | `estimated` | `simulated`) and plain-English `limitations`, and calibrated confidence (never overclaiming `"clear"` on simulated, degraded, scheduled, estimated, or overlapping-range comparisons).
- **Demo Mode vs. Live Mode:**
  - **Demo Mode (default when `WALK_OR_WAIT_DEMO_MODE=true` or `GOOGLE_MAPS_API_KEY` is unset):** Uses explicitly labeled simulated GTA fixtures (`src/worker/providers/demo-fixtures.ts`) with zero outbound fetches, covering curated TTC, GO Transit, VIVA/YRT, and degraded TTC scenarios plus deterministic Haversine estimates for any valid GTA coordinates. Results surface `dataBasis: "simulated"` in a single compact top notice.
  - **Live Mode (when `WALK_OR_WAIT_DEMO_MODE=false` and `GOOGLE_MAPS_API_KEY` is set server-side):** Proxies Google Maps **Places API (New)** (`X-Goog-FieldMask: id,location,formattedAddress` to stay on Essentials and avoid the `displayName` Pro SKU) and **Routes API v2** (`WALK`, `TRANSIT`, and `DRIVE` with `TRAFFIC_AWARE` and automatic `429` traffic-shedding fallback), with zero Google route/ETA caching and Google Maps deep links.
  - **Live Keyless GTA Transit Feeds (`ttc-alerts.ts`, `ttc-subway.ts`, `yrt-alerts.ts`, `GET /api/ttc/status`, `GET /api/transit/status`):** Fetches keyless official TTC GTFS-RT service alerts (`https://gtfsrt.ttc.ca/alerts/all?format=text`), live TTC subway trip updates (`https://gtfsrt.ttc.ca/trips/subway?format=text`, covering Lines `1`, `2`, `4`, and `6` with per-line `lineTripCounts` — explicitly noting Line 5 Eglinton is absent from the live feed and downgrading Line 5 / uncovered subway trips to `scheduled` / `SUBWAY_NO_LIVE`), and live keyless **YRT / VIVA** GTFS-RT binary protobuf service alerts (`https://rtu.york.ca/gtfsrealtime/ServiceAlerts`, matched to Viva/YRT legs in Live Mode). All three feeds use **in-flight single-flight coalescing** and a **90s Anti-Flap Last-Known-Good (LKG) cache guard** that rejects empty 0-entity flaps and HTML-on-200 responses.
- **Resilience & Graceful Degradation:** Parallel `Promise.allSettled` upstream calls with bounded timeouts (`2.8s` Google, `2.2s` TTC/YRT), Haversine walk fallback when Google Walk fails, partial results with clear degraded notices when one provider fails, and actionable `503` recovery preserving user inputs.
- **Verification & Feature-Based Preview CI (`tests/`, `.github/workflows/`):**
  - 32 GTA golden commute scenarios + deterministic uncertainty, calibration, dominance, and monotonicity invariants (`tests/evals/`).
  - Real `workerd` integration, ToS header, TTC/YRT Anti-Flap LKG & single-flight coalescing, secret-redaction, and fault-injection tests (`tests/worker/` via `@cloudflare/vitest-plugin`).
  - Real Chromium & WebKit Playwright + `@axe-core/playwright` E2E tests (`tests/e2e/commute.spec.ts`) covering mobile/desktop flows, recent trips & GPS non-persistence, 1-tap auto-submit, `AbortController` race safety, stale-tab guard, PWA assets, and Light/Dark WCAG AA.
  - Pure TypeScript live canary (`bun run canary` / `scripts/live-canary.ts`) wired into `.github/workflows/live-canary-eval.yml`, plus fork-safe Cloudflare Workers Preview deploy & PR-close teardown in `.github/workflows/pr-quality-gate.yml`.

---

## Planned Direction (Phase 2+ — Not Yet Implemented)

- **Direct Agency GTFS-RT Feeds:** Direct TTC surface GTFS-RT bus-bunching/occupancy ingestion (`bustime.ttc.ca` / `gtfsrt.ttc.ca`, via scheduled Cron/KV or Workers Paid to respect Workers Free's 10 ms CPU ceiling), direct Metrolinx GO Transit Open Data (`api.openmetrolinx.com`), and direct YRT/VIVA vehicle/trip GTFS-RT feeds (`rtu.york.ca/gtfsrealtime/{VehiclePositions,TripUpdates}`, extending the live YRT/VIVA ServiceAlerts already integrated).
- **Additional Commute Factors:** Automatic fare, parking-price, and live weather forecast feeds (`POST /api/compare` already supports optional API-level cost/weather preferences, while the simplified UI keeps defaults uncluttered).
- **Model evaluation:** Validate Jev against labeled TTC disruptions before allowing it to change the winning mode. A modeled alert probability is not a calibrated probability of an on-time trip.

---

## Local Development

**Prerequisites:** [Bun](https://bun.sh/) and Node.js `>=22.0.0`.

```bash
# 1. Install dependencies
bun install

# 2. Configure local Worker environment (Demo Mode works out of the box with no API key)
cp -n .dev.vars.example .dev.vars

# 3. Start the local API (127.0.0.1:8787) and Vite
bun run dev
```

### Environment Variables & Secret Hygiene

- Copy [`.dev.vars.example`](.dev.vars.example) to `.dev.vars` for local `wrangler dev`.
- **Never commit `.env` or `.dev.vars`** (both are gitignored).
- Rotate any credentials from the legacy tracked `.env`; removing the file does not remove it from Git history.
- To enable **Live Mode** locally, set `WALK_OR_WAIT_DEMO_MODE=false` and add a scoped `GOOGLE_MAPS_API_KEY` (Routes API + Places API New enabled with daily GCP quota caps) inside `.dev.vars`.
- The Bun dev API and Wrangler both read `.dev.vars`, **not** the tracked `.dev.vars.example`. Restart `bun run dev` after editing. `curl http://127.0.0.1:8787/api/health` should return `mode: "live"` and, with a key, `jev: "configured"`; that confirms what the running API loaded, not provider success.
- `bun run dev` uses Bun's proxy-aware fetch so local providers are reachable behind an HTTPS proxy. Use `bun run dev:workerd` for local Cloudflare runtime parity on a network that permits its outbound requests. Production, preview, and Worker tests still use workerd. Jev uses manual redirect handling in both runtimes; redirects are rejected without forwarding the key.
- **Optional API trip preferences (`POST /api/compare`):** The API accepts optional `preferences` (departure offset, parking buffer, comfortable walk threshold, driving toggle, CAD fares/driving costs + value of time, and weather walk weighting of 1.5× or 2× as a preference rather than a forecast; cost and comfort affect ranking only, while the simplified mobile UI uses clean defaults). Driving totals and arrival times include parking once. Provider boarding times are itinerary departures, not confirmed live vehicle positions. Each live mode links to its route in Google Maps inside `Details`.
- **Optional Jev integration (`TYPESAFE_API_KEY`):** Optionally set the server-only `TYPESAFE_API_KEY` in `.dev.vars` (see `.dev.vars.example`) or as a Worker secret. When unset, the app degrades cleanly to deterministic rules. In live mode the Worker sends only matched public TTC alert headlines to [TypeSafe System One](https://docs.typesafe.ai/primitives/noul), never locations or fares. A disruption probability of 85% or higher flags uncertain conditions without changing ETAs or mode rankings. Stale/missing TTC alerts reduce confidence for TTC itineraries without calling Jev. Missing keys, a 1.2-second timeout, or invalid results leave deterministic scoring in place. No paid model calls in demo mode. The compare log reports `jevKeyConfigured` and `jevOutcome`; a failed attempt also emits `jev.assessment_failed` with the same `requestId`, the failure category, and the HTTP status when available. Logs never include provider bodies or credentials.

### Enable live routing and Jev on Cloudflare Workers

After merging, check out the merged revision, install dependencies, and build the web assets. In the Cloudflare account that owns `walk-or-wait`, configure these **production Worker secrets** at the interactive prompts. The binding names are case-sensitive. Do not put the values in `wrangler.jsonc`, the client, or a shell command.

```bash
bun install --frozen-lockfile
bun run build
bunx wrangler secret put GOOGLE_MAPS_API_KEY --env=""
bunx wrangler secret put TYPESAFE_API_KEY --env=""
bunx wrangler deploy --env=""
```

If the Worker does not exist yet, Wrangler may prompt to create it. GitHub secrets and local `.dev.vars` do **not** automatically become Worker bindings. Production defaults to `WALK_OR_WAIT_DEMO_MODE=false`; PR previews intentionally remain simulated and do not need either key.

Visit `/api/health` on the deployed URL. `mode: "live"` and `jev: "configured"` confirm the bindings are present, not that either provider accepted a request. Compare a TTC itinerary: `recommendation.alertJudgment.status: "assessed"` confirms a successful Jev call; `no_alert` means there was no matching alert, and `feed_degraded` means the feed was not fresh enough to assess. Neither is a key error. `unavailable` means the call did not produce a usable judgment; check TypeSafe billing/key status and retry on a fresh matched alert.

---

## Scripts & Verification Commands

| Command | Purpose |
|---|---|
| `bun run dev` | Run proxy-aware local API (`127.0.0.1:8787`) and Vite in parallel |
| `bun run dev:workerd` | Run the local Cloudflare Worker emulator and Vite |
| `bun run check:no-js` | Verify zero `.js`, `.jsx`, `.mjs`, or `.cjs` files exist in the repository |
| `bun run lint` | Run Biome lint & format checks across source, tests, scripts, and configs |
| `bun run format` | Auto-format repository files with Biome |
| `bun run typecheck` | Run strict TypeScript checks (`tsconfig.worker.json` and `tsconfig.web.json`) |
| `bun run test:evals` | Run deterministic golden commute scenarios & property invariants (Vitest) |
| `bun run test:worker` | Run Hono Worker contract, ToS, and fault-injection tests on real `workerd` |
| `bun run test:e2e` | Run Playwright + `axe-core` E2E tests (Chromium & WebKit) against built app |
| `bun run canary` | Run live keyless TTC Alerts, TTC Subway & YRT/VIVA Alerts canary (`scripts/live-canary.ts`) |
| `bun run test` | Run `test:evals` + `test:worker` |
| `bun run build` | Build frontend (`dist/client`) and run strict typechecks |
| `bun run deploy:dry-run` | Build frontend and verify Cloudflare Worker bundle via `wrangler deploy --dry-run` |

---

## Repository Layout

```text
public/       # Zero-JS PWA web manifest & vector icon (manifest.webmanifest, icon.svg)
src/
  shared/     # Pure TS domain types, Zod schemas (GTA bounds), grounded deterministic scorer
  worker/     # Hono Cloudflare Worker, Google Maps, live TTC alerts/subway & YRT alerts, Jev, demo fixtures
  web/        # Simplified 2-state React 19 + Tailwind v4 mobile-first UI (Light/Dark, recent trips)
tests/
  evals/      # 32 GTA golden scenarios + uncertainty, calibration, dominance & monotonicity invariants
  worker/     # Real workerd API contract, ToS, TTC/YRT Anti-Flap LKG, single-flight & fault tests
  e2e/        # Playwright + axe-core Chromium & WebKit mobile/desktop E2E suite
  fixtures/   # Recorded sanitized Google Maps, TTC textproto & YRT binary protobuf fixtures
scripts/      # check-no-js.ts guardrail, live-canary.ts & local proxy-aware dev-api.ts
docs/research/
  01-requirements-and-audit.md          # Legacy 2019 audit, requirements & traceability
  02-apis-and-data.md                   # 2026 Google Maps, TTC, GO & YRT/VIVA API research
  03-architecture-and-decision-model.md # Stack, Cloudflare vs Vercel & decision model design
  04-ux-mobile-first.md                 # Mobile-first UX, Light/Dark WCAG AA tokens & states
  05-testing-and-environments.md        # E2E testing strategy & feature-based preview envs
  06-key-audit-and-rotation.md          # 2019 vs .dev.vars key audit, live TTC proof & rotation plan
```

---

## License

MIT — see [LICENSE](LICENSE).
