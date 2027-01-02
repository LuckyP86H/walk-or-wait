# 06 — API Key Audit, Live Verification & Secret Rotation Plan

**Project:** Walk-or-Wait (`/Users/phzxu/Downloads/projects/walk-or-wait`)  
**Audit Date:** 2027-01-02 (UTC)  
**Scope:** Forensic audit of legacy 2019 `.env` vs. current TypeScript `.dev.vars` / Cloudflare Worker secret configuration, safe in-memory validity verification of Google Maps keys, live verification of keyless TTC transit feeds, and copy-pasteable user cleanup & deployment steps.

> **Strict Secret Hygiene Notice:** Zero secret values, prefixes, lengths, URLs with embedded keys, or credential characters were printed, logged, or included anywhere in this audit or document. All live key probes ran strictly in-memory with explicit secret redaction and emitted only HTTP status codes and sanitized API status strings.

---

## Executive Summary

1. **TTC real-time transit data uses ZERO API keys.** Official TTC GTFS-Realtime feeds (`gtfsrt.ttc.ca` and `bustime.ttc.ca`) are keyless Open Government Licence – Toronto endpoints and were verified **live right now** (`36` live alerts in `151 ms`; `65` live subway `trip_update` entities across Lines `1`, `2`, `4`, `6` in `61–71 ms`; `81.7 KB` live surface vehicles feed in `102 ms`).
2. **The legacy 2019 `.env` `API_KEY` was for Google Maps (NOT TTC) and is ALREADY DEAD / REVOKED.** It was accidentally committed in June–July 2019 by two bootcamp teammates (`SharonC` and `Holly`) who believed `.env` was gitignored. Safe in-memory probes confirm Google rejects it across legacy Distance Matrix (`REQUEST_DENIED: This API project was not found`), Routes API v2 (`400 INVALID_ARGUMENT: API Key not found`), and Places API New (`400 INVALID_ARGUMENT: API Key not found`). It poses **zero active Google Cloud billing or abuse risk**.
3. **Your local `.dev.vars` ALREADY has a distinct, active, working Google Maps API key.** Verified untracked (`git ls-files .dev.vars = 0`, gitignored at `.gitignore:4`), confirmed distinct from the dead 2019 `.env` key (`envKeyMatchesDevVarsKey = false`), configured with `WALK_OR_WAIT_DEMO_MODE=false`, and verified **live (`HTTP 200`)** on both **Routes API v2** (`1` route returned) and **Places API New** (`5` autocomplete suggestions returned).
4. **Cloudflare remote secrets still need interactive setup.** `CI=1 bunx wrangler whoami` confirmed Wrangler's local OAuth token is expired (`Not logged in`), so remote Cloudflare Worker secrets (`bunx wrangler secret list`) could not be checked from this session. Before deploying Live Mode to Cloudflare, log in interactively (`bunx wrangler login`) and set `GOOGLE_MAPS_API_KEY` (plus optional `TYPESAFE_API_KEY`) via `bunx wrangler secret put`.
5. **Next actions for Paul:** (a) delete the obsolete local 2019 `.env` file (`rm .env`); (b) verify API restrictions & daily quota caps on the active `.dev.vars` Google Maps key in Google Cloud Console; (c) push secrets to Cloudflare Workers with `wrangler secret put`. No TTC key is needed.

---

## 1. Forensic Audit of Legacy 2019 vs. Current Key Configuration

### 1.1 Legacy 2019 `.env` Git History (`legacy-2019` tag)

`git log --format="%h %ai %an <%ae> %s" legacy-2019 -- .env` shows `.env` was committed three times in summer 2019 by two bootcamp teammates (never by Paul):

| Commit | Date | Author | Commit Message |
|---|---|---|---|
| `3fac853` | `2019-06-28 21:24:42 -0400` | `SharonC <sharon.s.c.chien@gmail.com>` | `"won't be too different from last commit on git as an .env file is updated and it is git ignored"` |
| `32c7a1d` | `2019-07-07 21:56:18 -0400` | `Holly <snowflake@Hollys-MacBook-Pro.local>` | `"some linting, front end changes and algorithm"` |
| `d76ef50` | `2019-07-09 19:25:12 -0400` | `SharonC <sharon.s.c.chien@gmail.com>` | `"add jawdb url to .env"` |

**Root cause in 2019:** `client/.gitignore` ignored `.env`, but root `.gitignore` only listed `node_modules`, so root `.env` was mistakenly tracked and pushed to `walk-wait/WalkWaitApp`.

**Current tracking status on `main`:**
- `git ls-files .env` -> **`0`** (untracked via `git rm --cached .env`).
- `git check-ignore -v .env` -> matched by `.gitignore:2` (`.env`).
- Local file `.env` still exists on disk with two non-empty variables (names inspected only — values never printed):
  - `API_KEY` (`non_empty=true`) -> used in `legacy-2019:controllers/appController.js:265` and dead `routes/apiroutes.js:54` for **Google Maps Distance Matrix API**.
  - `JAWSDB_URL` (`non_empty=true`) -> used in `legacy-2019:models/index.js:12` (via `config/mysql/config.js:19`) for the retired **Heroku JawsDB MySQL** add-on.
  - *(Note: `APP_ID` / `APP_CODE` referenced in dead `legacy-2019:routes/apiroutes.js:12` for HERE Geocoder v6.2 are NOT present in `.env`.)*

### 1.2 Current TypeScript Architecture Secret & Env Inventory

| Location | Git Tracked? | Variables / Secrets Present (Names Only) | Role & Notes |
|---|---|---|---|
| **Local `.env`** *(obsolete 2019)* | No (`git ls-files` = `0`, ignored `.gitignore:2`) | `API_KEY` (`non_empty`), `JAWSDB_URL` (`non_empty`) | **Obsolete — NOT read by Cloudflare Workers or Vite.** Safe to delete locally (`rm .env`). |
| **Local `.dev.vars`** *(active local Worker)* | No (`git ls-files` = `0`, ignored `.gitignore:4`) | `GOOGLE_MAPS_API_KEY` (`non_empty`, **distinct from `.env` `API_KEY`**), `WALK_OR_WAIT_DEMO_MODE` (`"false"`), `TYPESAFE_API_KEY` (`non_empty`) | Read by `wrangler dev` locally. Enables Live Mode locally. |
| **`.dev.vars.example`** *(template)* | Yes (safe template) | `GOOGLE_MAPS_API_KEY=`, `WALK_OR_WAIT_DEMO_MODE=false`, `TYPESAFE_API_KEY=` | Empty placeholder values only. |
| **`wrangler.jsonc`** *(Worker config)* | Yes (safe config) | `ENVIRONMENT` (`"production"` / `"preview"`), `WALK_OR_WAIT_DEMO_MODE` (`"false"` prod / `"true"` preview) | Zero secrets in config; preview defaults safely to Demo Mode. |
| **`src/worker/env.ts`** (`WorkerEnv`) | Yes (code) | `ASSETS`, `ENVIRONMENT`, `GOOGLE_MAPS_API_KEY`, `TYPESAFE_API_KEY`, `WALK_OR_WAIT_DEMO_MODE`, `RATE_LIMIT_MAX_PER_MIN` | Server-side bindings only; never exposed to `src/web/`. |
| **`.github/workflows/pr-quality-gate.yml`** | Yes (CI) | `GITHUB_TOKEN`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | Scoped strictly to same-repo PR previews (blocked on fork PRs). |
| **`.github/workflows/live-canary-eval.yml`** | Yes (CI) | `CANARY_AUTH_TOKEN` (optional), `STAGING_BASE_URL` (env var) | Scheduled weekday canary only (no PR triggers). |
| **Cloudflare Remote Worker (`wrangler`)** | Remote | **Not inspectable from this session** | `CI=1 bunx wrangler whoami` returned `Not logged in` (expired OAuth token; `CLOUDFLARE_API_TOKEN` unset). |

### 1.3 Service-by-Service Clarity: Which Key Powers What?

| Data / Service | Requires API Key? | Exact Env Variable (New App) | Current Status |
|---|---|---|---|
| **TTC Real-Time Alerts & Subway Trips** (`gtfsrt.ttc.ca`) | **NO (Keyless Open Data)** | *None* | **Live & Verified** (`fetchTtcAlerts()` + `/trips/subway` returning real data) |
| **TTC Surface GTFS-RT** (`bustime.ttc.ca/gtfsrt/*`) | **NO (Keyless Open Data)** | *None* | **Live & Verified** (deferred to Phase 2 Cron/Paid Worker due to 10 ms Free CPU cap) |
| **YRT / VIVA GTFS-RT** (`rtu.york.ca`) | **NO (Keyless Open Data)** | *None* | Planned Phase 2 |
| **Google Maps Routes v2 + Places API (New)** | **YES** | `GOOGLE_MAPS_API_KEY` | **Active in local `.dev.vars`** (`HTTP 200`); must still be pushed to Cloudflare Worker secrets |
| **TypeSafe Jev (Optional TTC alert scoring)** | **Optional** | `TYPESAFE_API_KEY` | Present in local `.dev.vars` (`src/worker/providers/jev.ts`); degrades cleanly to deterministic rules when unset |
| **GO Transit / Metrolinx** (`api.openmetrolinx.com`) | **YES (Free Access Key)** | *(Phase 2 — not yet added)* | Planned Phase 2 (register free key when implementing direct GO adapter) |
| **Legacy 2019 Distance Matrix (`API_KEY`) & MySQL (`JAWSDB_URL`)** | Retired | *Removed from codebase* | **Dead / Retired** (`API_KEY` project deleted on Google Cloud) |

---

## 2. Empirical Verification Results

### 2.1 Safe In-Memory Google Maps Key Probes (2027-01-02)

An isolated in-memory `bun -e` check compared `.env` and `.dev.vars` keys without printing any secret characters, and ran minimal read-only probes (Union Station -> CF Toronto Eaton Centre):

| Key Tested | Matches 2019 `.env`? | Endpoint Tested | HTTP Status | API Status / Observed Result | Verdict |
|---|---|---|---|---|---|
| **2019 `.env` `API_KEY`** | — | Legacy Distance Matrix API | `200` | `REQUEST_DENIED` — *"This API project was not found. This API project may have been deleted or may not be authorized to use this API."* | **DEAD / REVOKED** |
| **2019 `.env` `API_KEY`** | — | Google Routes API v2 (`WALK`) | `400` | `INVALID_ARGUMENT` — *"API Key not found. Please pass a valid API key."* | **DEAD / REVOKED** |
| **2019 `.env` `API_KEY`** | — | Google Places API New (`autocomplete`) | `400` | `INVALID_ARGUMENT` — *"API Key not found. Please pass a valid API key."* | **DEAD / REVOKED** |
| **Local `.dev.vars` `GOOGLE_MAPS_API_KEY`** | **No (`false`)** | Google Routes API v2 (`WALK`) | **`200`** | `routeCount: 1`, `errorStatus: null` | **LIVE & WORKING** |
| **Local `.dev.vars` `GOOGLE_MAPS_API_KEY`** | **No (`false`)** | Google Places API New (`autocomplete`) | **`200`** | `suggestionCount: 5`, `errorStatus: null` | **LIVE & WORKING** |

*(Note: `TYPESAFE_API_KEY` in `.dev.vars` was intentionally NOT probed externally to avoid spending paid TypeSafe credits unnecessarily. Its provider code at `src/worker/providers/jev.ts:27` sends only public route-matched TTC alert headlines with `redirect: "manual"` to prevent credential forwarding on 3xx redirects.)*

### 2.2 Live Keyless TTC Transit Data Verification (2027-01-02 `01:11 UTC`)

Executed directly against official TTC public endpoints with **zero API key**:

| Feed / Adapter | Endpoint | HTTP Status | Latency | Payload / Parsed Evidence | Notes |
|---|---|---:|---:|---|---|
| **Worker TTC Alerts Adapter** (`src/worker/providers/ttc-alerts.ts`) | `https://gtfsrt.ttc.ca/alerts/all?format=text` | `200` | `151 ms` | **36 live TTC service alerts** (`status: "live"`, `ageSec: 0`) | Production adapter working live with Anti-Flap LKG guard |
| **TTC Subway Trip Updates** (3 live samples, 2s apart) | `https://gtfsrt.ttc.ca/trips/subway?format=text` | `200` (3/3) | `61–71 ms` | **65 live `trip_update` entities** (`81,376 B`), Lines **`1`, `2`, `4`, `6`** | Line 5 Eglinton absent; earlier probes showed ~17% intermittent 0-entity flapping (handled by Anti-Flap LKG guard) |
| **TTC Surface BusTime Vehicles** | `https://bustime.ttc.ca/gtfsrt/vehicles` | `200` | `102 ms` | `81,703 B` (`application/x-google-protobuf`, `Cache-Control: private`) | Keyless; deferred to Phase 2 Cron/Paid Worker (`02`/`03`) |

### 2.3 Secret Isolation Proof in the New TypeScript Worker (`workerd`)

Ran `bun run test:worker` against real Cloudflare `workerd` (`@cloudflare/vitest-plugin@1.13.2`):
- **Result:** **25/25 passed** (`tests/worker/health.test.ts`: 3 passed; `tests/worker/api.integration.test.ts`: 22 passed).
- **Verified Secret Guardrails:**
  - `tests/worker/api.integration.test.ts:860` (`redacts ?key=, API keys, and Authorization headers cleanly`): verifies `redactUrl()` and `redactSensitiveText()` strip `?key=`, raw API keys, and `Authorization` headers.
  - `tests/worker/api.integration.test.ts:876` (`never emits API keys or raw user GPS coordinates into structured logs or error responses`): injects a synthetic `env.GOOGLE_MAPS_API_KEY` inside `workerd` and asserts zero secret characters and zero user GPS coordinates appear in either HTTP responses or structured `console.info` logs.
  - `src/worker/index.ts:448-449`: `app.onError` explicitly passes `[c.env.GOOGLE_MAPS_API_KEY, c.env.TYPESAFE_API_KEY]` to `redactSensitiveText()` before logging.
  - `src/worker/providers/google-maps.ts:24`: enforces `X-Goog-FieldMask: id,location,formattedAddress` (never `displayName`) and passes the key only in server-side `X-Goog-Api-Key` headers (never in client code or URLs).

---

## 3. Exact User Actions Required

### Step A: Remove Obsolete Local 2019 `.env` (Recommended Now)

The local `.env` file is unused by the new TypeScript app, untracked in git, and its Google `API_KEY` is already dead on Google Cloud. Remove it so no stale 2019 `JAWSDB_URL` or dead key sits in the workspace:

```bash
cd /Users/phzxu/Downloads/projects/walk-or-wait
rm .env
git status --short
```

**Note on Git History (`legacy-2019`):**
- The 2019 `.env` commits (`3fac853`, `32c7a1d`, `d76ef50`) originate from the public upstream repo (`walk-wait/WalkWaitApp`) and are preserved under local tag `legacy-2019`.
- Because `API_KEY` is already deleted on Google Cloud and `JAWSDB_URL` was a 2019 bootcamp Heroku MySQL add-on committed by a teammate, **there is no active Google Maps exposure**.
- If you still prefer that `origin` (`LuckyP86H/walk-or-wait`) never carries `.env` in pushed history, you have two clean options before pushing `main`:
  1. **Keep `legacy-2019` local only** and start a clean initial commit on `main` (or scrub `.env` across all commits with `git filter-repo --invert-paths --path .env` — note that rewriting history changes commit SHAs and requires force-pushing if those commits were already pushed).

### Step B: Harden Restrictions & Push Active Keys to Cloudflare Secrets

Because `.dev.vars` **already contains a working `GOOGLE_MAPS_API_KEY`** (verified `HTTP 200` on Routes v2 & Places New), you do **not** need to replace it unless you want a fresh key. Do verify its Google Cloud Console guardrails and push it to Cloudflare:

1. **Verify Google Cloud Console restrictions** at [Google Cloud Credentials](https://console.cloud.google.com/apis/credentials):
   - **API restrictions -> Restrict key:** allow ONLY **Routes API** and **Places API (New)** (do **not** enable legacy Distance Matrix, Directions, or Places API).
   - **Application restrictions:** Leave unrestricted for server-side Cloudflare Worker egress (never embed this key in `src/web/` or browser code).
   - **Daily Quotas & Billing Alerts** (to stay inside the `$0/mo` 5,000-comparison free tier):
     - Cap **Routes API (`Compute Routes Pro`)** around `~150–160 req/day` (`~5,000/mo` free cap) and **Places API (New) / Routes Essentials** around `~300 req/day` (`~10,000/mo` free cap).
     - Set a GCP Billing Budget Alert at `$1` and `$5`.
2. **Authenticate Wrangler and set production Cloudflare Worker secrets** (never commit `.dev.vars`):
   ```bash
   cd /Users/phzxu/Downloads/projects/walk-or-wait
   bunx wrangler login
   bunx wrangler whoami
   bunx wrangler secret put GOOGLE_MAPS_API_KEY
   # Optional — only if enabling live Jev TTC alert scoring in production:
   bunx wrangler secret put TYPESAFE_API_KEY
   bunx wrangler secret list
   ```
3. **Configure GitHub Actions Repository Secrets (for PR Preview CI in `.github/workflows/pr-quality-gate.yml`):**
   - In GitHub Repo -> *Settings -> Secrets and variables -> Actions*: add `CLOUDFLARE_API_TOKEN` (Workers Scripts: Edit, Account Settings: Read) and `CLOUDFLARE_ACCOUNT_ID`.
   - Preview deploys default to `WALK_OR_WAIT_DEMO_MODE="true"` (`wrangler.jsonc:21`), so PR previews do **not** require `GOOGLE_MAPS_API_KEY` unless you explicitly opt in.

### Step C: TTC & Future GTA Agency Keys

- **TTC (`gtfsrt.ttc.ca`, `bustime.ttc.ca`):** **No action needed — zero API key required.** Already working live today.
- **YRT / VIVA (`rtu.york.ca`, Phase 2):** **Zero API key required** (static GTFS ZIP uses a one-time download form at `https://forms.yrt.ca/YRT-GTFS-Data`).
- **GO Transit / Metrolinx (`api.openmetrolinx.com`, Phase 2 only):** When ready for Phase 2 direct GO feeds, register a free Access Key at `https://api.openmetrolinx.com/OpenDataAPI/` and store it exclusively via `.dev.vars` + `bunx wrangler secret put METROLINX_API_KEY` (never in `.env` or source, and always behind a 45–60s server-side coalesced cache).
