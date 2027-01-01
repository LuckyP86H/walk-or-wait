# Walk-or-Wait

A solo side project forked from [`walk-wait/WalkWaitApp`](https://github.com/walk-wait/WalkWaitApp), rebuilt as a clean, mobile-first Greater Toronto Area (GTA) travel decision web app comparing **Walk**, **Public Transit**, and **Drive**.

> **History & Status:** The original 2019 React/Express/MySQL/`binomial-probability` prototype is preserved on the local git tag `legacy-2019` (`521b4fa`). The current codebase on `main` is the **100% TypeScript MVP v1 foundation** (zero `.js`/`.jsx`/`.mjs`/`.cjs` files, enforced by `bun run check:no-js`).

---

## What Is Implemented Now (MVP v1)

- **100% TypeScript Full-Stack Architecture:**
  - **Backend (`src/worker/`):** Cloudflare Workers + Hono API (`GET /api/health`, `POST /api/places/autocomplete`, `POST /api/places/resolve`, `POST /api/compare`), serving the built SPA via Workers `ASSETS`, with security headers (`X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, `Cache-Control: no-store`), per-IP rate limiting, and structured JSON logs with zero API keys or user GPS coordinates.
  - **Frontend (`src/web/`):** Mobile-first Vite + React 19 + Tailwind v4 browser UI (no native app) with **Light and Dark themes** (WCAG AA contrast, OS preference + `localStorage` toggle, no 3rd eye-protection theme), guest-first zero-login flow, GPS origin with full manual GTA combobox fallback, map-free decision cards, expandable leg breakdowns, and required Google Maps + TTC Open Data attributions.
  - **Shared Contracts & Decision Engine (`src/shared/`):** Strict TypeScript types, Zod request/GTA-bounds validation, and a pure **deterministic generalized-time scorer** (`src/shared/decision.ts`) producing repeatable rankings and plain-language trade-offs (replacing the legacy random `binomial-probability` heuristic).
- **Demo Mode vs. Live Mode:**
  - **Demo Mode (default when `WALK_OR_WAIT_DEMO_MODE=true` or `GOOGLE_MAPS_API_KEY` is unset):** Uses explicitly labeled simulated GTA fixtures (`src/worker/providers/demo-fixtures.ts`) covering curated TTC, GO Transit, VIVA/YRT, and degraded TTC scenarios plus deterministic Haversine estimates for any valid GTA coordinates. A visible banner labels results as simulated.
  - **Live Mode (when `WALK_OR_WAIT_DEMO_MODE=false` and `GOOGLE_MAPS_API_KEY` is set server-side):** Proxies Google Maps **Places API (New)** (`X-Goog-FieldMask: id,location,formattedAddress` to stay on Essentials and avoid the `displayName` Pro SKU) and **Routes API v2** (`WALK`, `TRANSIT`, and `DRIVE` with `TRAFFIC_AWARE` and automatic `429` traffic-shedding fallback), with zero Google route/ETA caching and Google Maps deep links.
  - **Live TTC Service Alerts:** Fetches keyless official TTC GTFS-RT alerts (`https://gtfsrt.ttc.ca/alerts/all?format=text`) with an **Anti-Flap Last-Known-Good (LKG) cache guard** that rejects empty 0-entity flaps and HTML-on-200 responses.
- **Resilience & Graceful Degradation:** Parallel `Promise.allSettled` upstream calls with bounded timeouts (`2.8s` Google, `2.2s` TTC), Haversine walk fallback when Google Walk fails, partial results with clear degraded banners when one provider fails, and actionable `503` recovery preserving user inputs.
- **Verification & Feature-Based Preview CI (`tests/`, `.github/workflows/`):**
  - 28 GTA golden commute scenarios + deterministic property invariants (`tests/evals/`).
  - Real `workerd` integration, ToS header, secret-redaction, and fault-injection tests (`tests/worker/` via `@cloudflare/vitest-plugin`).
  - Real Chromium & WebKit Playwright + `@axe-core/playwright` E2E tests (`tests/e2e/commute.spec.ts`).
  - GitHub Actions PR Quality Gate + fork-safe Cloudflare Workers Preview deployment & PR-close teardown (`.github/workflows/pr-quality-gate.yml`), plus a scheduled weekday live TTC alerts canary (`.github/workflows/live-canary-eval.yml`).

---

## Planned Direction (Phase 2+ — Not Yet Implemented)

- **Direct Agency GTFS-RT Feeds:** Direct TTC surface GTFS-RT bus-bunching/occupancy ingestion (`bustime.ttc.ca` / `gtfsrt.ttc.ca`, via scheduled Cron/KV or Workers Paid to respect Workers Free's 10 ms CPU ceiling), direct Metrolinx GO Transit Open Data (`api.openmetrolinx.com`), and direct YRT/VIVA GTFS-RT (`rtu.york.ca`).
- **Additional Commute Factors:** Automatic fare, parking-price and forecast feeds. The current planner accepts commuter-entered costs and weather preferences.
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
- **Departure and trip preferences:** choose leave-now or a future offset, parking time, comfortable walk, and whether to include driving. Enter CAD fares and driving costs plus minutes you would spend to save a dollar. The weather setting weights walking minutes (including transit access) by 1.5× or 2×; it is a user preference, not a forecast. Cost and comfort affect ranking only. Driving totals and arrival times include parking once. Provider boarding times are itinerary departures, not confirmed live vehicle positions. Each live mode links to its route in Google Maps.
- **Optional Jev integration:** set the server-only `TYPESAFE_API_KEY` in `.dev.vars` (or a Worker secret). In live mode the Worker sends only matched public TTC alert headlines to [TypeSafe System One](https://docs.typesafe.ai/primitives/noul), never locations or fares. A disruption probability of 85% or higher flags uncertain conditions without changing ETAs or mode rankings. Stale/missing TTC alerts reduce confidence for TTC itineraries without calling Jev. Missing keys, a 1.2-second timeout, or invalid results leave deterministic scoring in place. No paid model calls in demo mode. The compare log reports `jevKeyConfigured` and `jevOutcome`; a failed attempt also emits `jev.assessment_failed` with the same `requestId`, the failure category, and the HTTP status when available. Logs never include provider bodies or credentials.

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
| `bun run test` | Run `test:evals` + `test:worker` |
| `bun run build` | Build frontend (`dist/client`) and run strict typechecks |
| `bun run deploy:dry-run` | Build frontend and verify Cloudflare Worker bundle via `wrangler deploy --dry-run` |

---

## Repository Layout

```text
src/
  shared/     # Pure TS domain types, Zod schemas (GTA bounds), deterministic decision engine
  worker/     # Hono Cloudflare Worker, Google Maps & TTC alerts providers, demo fixtures
  web/        # React 19 + Tailwind v4 mobile-first UI (Light & Dark themes)
tests/
  evals/      # 28 GTA golden scenarios + reproducibility/dominance/monotonicity invariants
  worker/     # Real workerd API contract, ToS, secret-redaction & fault-injection tests
  e2e/        # Playwright + axe-core Chromium & WebKit mobile/desktop E2E suite
  fixtures/   # Recorded sanitized Google Maps & TTC GTFS-RT textproto fixtures
scripts/      # check-no-js.ts repository guardrail
docs/research/
  01-requirements-and-audit.md          # Legacy 2019 audit, requirements & traceability
  02-apis-and-data.md                   # 2026 Google Maps, TTC, GO & YRT/VIVA API research
  03-architecture-and-decision-model.md # Stack, Cloudflare vs Vercel & decision model design
  04-ux-mobile-first.md                 # Mobile-first UX, Light/Dark WCAG AA tokens & states
  05-testing-and-environments.md        # E2E testing strategy & feature-based preview envs
```

---

## License

MIT — see [LICENSE](LICENSE).
