# Testing Strategy & Feature-Based Test Environments (v2 — Executable Engineering Blueprint)

> **Scope:** Walk-or-Wait solo re-architecture planning (`walk-or-wait`). This document defines a pragmatic, end-to-end-first testing strategy across **Frontend**, **Backend**, and **AI/Decision** layers, maps every requirement ID from [`01-requirements-and-audit.md`](./01-requirements-and-audit.md) (`FR-01..09`, `NFR-01..07`, `SEC-01..05`) to concrete automated gates, provides **copy-paste-ready Vitest/`workerd`, Eval, and GitHub Actions YAML blueprints**, evaluates **Feature-Based Test Environments**, models **CI costs & flake prevention**, and records **empirical multi-engine Playwright + `axe-core` evidence** against [`ux-prototype.html`](./ux-prototype.html) without modifying any legacy application code or `package.json`.

---

## 1. Executive Summary & Testing Philosophy

### 1.1 Current Baseline (Verified Legacy Audit)

An inspection of the existing 2019 prototype repository confirms there is **zero automated verification today**:

| Repo Artifact | Verified Current State | Why It Matters for Re-Architecture |
| :--- | :--- | :--- |
| [`package.json`](../../package.json) | `"test": "echo \"Error: no test specified\" && exit 1"` (`L11`); `engines` targets Node `10.15.0` / npm `6.9.0` (`L4-L7`). | No runnable test harness or CI gate exists; runtime & dependencies are EOL. |
| [`tests.js`](../../tests.js) | `L1-L52`, **100% commented out**, referencing non-existent `operations.*` helpers and invalid assertions (`assert.equal(false, true)`, missing second arg in `assert.equal(999999)`). | Legacy tests were abandoned sketches, never wired to Mocha or CI. |
| [`server.js`](../../server.js) | `L33-L37` comment `// If running a test, set syncOptions.force to true`, then immediately set `syncOptions.force = false;`. | Even the stub test-mode database reset was disabled. |
| [`controllers/appController.js`](../../controllers/appController.js) & [`models/index.js`](../../models/index.js) | Cannot boot today: parse-time `SyntaxError` in `coeff(n, k)` (`appController.js:320-329`, redeclared `const n`/`k` at `L321-L322`) and removed `sequelize.import` (`models/index.js:29` vs `sequelize@6.0.0`). At runtime, injects unseeded `Math.random()` into ETA math (`L64, L66, L81-L82`), corrupts the `999999` sentinel (`L83` before `L90`), uses a 15-of-16 boolean table (`L282-L317`), swallows errors via `catch (error) { return error }` (`L123, L253, L266`) returning HTTP 200 raw errors (`L102-L104`), splits localized `duration.text` (`L265-L278`), and calls dead `http://restbus.info` (`L10, L118, L120, L196`). | Classic failure modes that pure unit tests miss: broken third-party contracts, non-deterministic scoring, silent error swallowing, and missing degraded-mode behavior. |
| Repo Secret Hygiene (`.env` / `.gitignore`) | Verified via `git ls-files .env` in [`01-requirements-and-audit.md`](./01-requirements-and-audit.md) §1.4: `.env` is tracked in Git and omitted from `.gitignore` (contents never read). | **Pre-flight Phase 0 gate:** `.env` must be untracked (`git rm --cached .env`), added to `.gitignore`, and legacy credentials rotated before enabling any CI or preview secrets. |

### 1.2 Core Philosophy: Behavior-First, E2E-Anchored (Not Unit-Test-Heavy)

Walk-or-Wait is an integration-heavy, mobile-first decision utility. Its real failures happen at the **seams**:
- A mobile browser clips the primary action button or overflows horizontally on a 375px screen.
- Dark mode lowers text contrast outdoors or hides focus outlines.
- A transit agency feed (TTC / GO / VIVA) stalls for 8 seconds, returns stale timestamps, or has no real-time predictions for subway segments.
- Google Maps Routes changes a payload field or returns HTTP 429.
- A decision model or optional LLM produces an irrational or hallucinated recommendation (e.g., advising a 45-minute bus wait over a 10-minute walk, or inventing arrival minutes not present in live data).

Therefore, this strategy **deliberately avoids a traditional unit-test-heavy pyramid**:
- **Reserve unit tests strictly for high-leverage pure logic:** time/distance normalization, Zod contract parsers, and deterministic decision invariants.
- **Anchor confidence in realistic end-to-end and boundary tests:** browser E2E flows across mobile & desktop viewports, runtime-faithful backend integration tests with recorded upstream HTTP fixtures + fault injection, golden commute-scenario evaluations, and scheduled live-API canaries.

### 1.3 Claim-Boundary Discipline (Never Overstate What a Test Proves)

Every test tier in this plan explicitly separates **what it proves** from **what it does NOT prove**:

| Test Layer | What Runs for Real | What Is Simulated / Scoped Out | What Passing Proves | What Passing Does **NOT** Prove |
| :--- | :--- | :--- | :--- | :--- |
| **Prototype DOM E2E** (Section 7) | Real Chromium & WebKit engines, real CSS/layout/DOM, `axe-core` WCAG rules, real click/keyboard interactions | Mocked in-browser commute scenarios (no backend or live transit feeds) | Mobile/desktop layout, zero overflow, Light & Dark contrast, keyboard/a11y, state transitions, client render speed | Real API reliability, backend timeouts, real GPS/cellular behavior, physical iOS Safari viewport chrome |
| **Backend Contract + Fault Suite** | Real TypeScript API handlers inside production-equivalent runtime (`workerd`/Miniflare or Node), real Zod parsers, real decision engine | Outbound HTTP intercepted at network boundary (MSW v2 / recorded snapshots + injected timeouts/5xx/429/stale feeds) | Routing, aggregation, timeout budgets, error normalization, graceful degradation, zero secret leakage | Live upstream API auth validity, unannounced third-party schema changes, real-world latency |
| **Preview URL E2E** | Real deployed frontend + backend on ephemeral branch URL + Playwright mobile/desktop + `axe-core` + CWV observers | Upstream external APIs default to deterministic recorded/mock fixtures on PRs (protects API quotas & secrets) | Build/bundle integrity, SSR/CSR hydration, preview routing, auth/security headers, complete UI↔API flow | Real third-party uptime or real iOS/Android hardware GPU/radio quirks |
| **Scheduled Live-API Canary** | Real staging/prod endpoints calling live Google Maps, TTC, GO, VIVA, and optional Jev/Gemini APIs on real GTA routes | Runs 1–2× daily during commute windows (not per-commit) | Live credentials work, upstream schemas still match Zod contracts, real latency & token spend within SLO | Exhaustive UI edge-case coverage |
| **Real-Device Release Smoke** | Physical iOS Safari & Android Chrome hitting live Preview/Staging URL over cellular/Wi-Fi | Manual 2-minute checklist pre-release (or cloud real-device grid later) | Native GPS prompts, dynamic URL bar (`100dvh`), notch safe areas, real touch momentum, outdoor legibility | Regression across 50+ automated edge cases |

### 1.4 Requirement-to-Test Traceability Matrix (Synced with `01-requirements-and-audit.md` v2)

Every confirmed functional, non-functional, and security requirement from `01-requirements-and-audit.md` maps to a concrete automated assertion and quality gate:

| Req ID | Requirement Summary | Automated Verification Mechanism | Enforcing Gate |
| :--- | :--- | :--- | :--- |
| **FR-01** | Dual Origin Input (GPS + Manual Fallback) | Playwright GPS granted (`grantPermissions`) + GPS denied/manual entry flow | Gate 2 (Preview E2E) |
| **FR-02** | Low-Friction Destination Search (`sessionToken` + Essentials mask) | Playwright keyboard combobox E2E + MSW header assertion (`X-Goog-FieldMask: id,location,formattedAddress`) | Gate 1 + Gate 2 |
| **FR-03** | 3-Mode Door-to-Door Comparison (Parallel Fan-Out) | `workerd` integration test verifying `Promise.allSettled` parallel Walk/Transit/Drive + live canary | Gate 1 + Gate 3 |
| **FR-04** | Deterministic Ranked Recommendation (Zero Jitter) | Repo-native golden suite (25–40 GTA cases) + 100× repeatability & dominance/monotonicity property tests | Gate 1 (PR Fast) |
| **FR-05** | Scannable Trade-Off Display (`360–430px` -> Desktop) | Playwright `320px/360px/375px/430px/1280px` zero-overflow + winner-first DOM invariant checks | Gate 2 (Preview E2E) |
| **FR-06** | Light & Dark Theme Parity (No 3rd Theme) | Playwright OS `prefers-color-scheme` + toggle + `localStorage` + `axe-core` WCAG AA in both themes | Gate 2 (Preview E2E) |
| **FR-07** | Partial & Degraded Mode Continuity | 10-scenario MSW fault matrix (timeout/429/503/stale/empty) + Playwright degraded/error recovery flows | Gate 1 + Gate 2 |
| **FR-08** | Guest-First Zero-Auth Usage | Clean Playwright `browser.newContext()` completes full trip with zero login/cookies/DB | Gate 2 (Preview E2E) |
| **FR-09** | Map-Free Google Attribution & Terms Links | Playwright DOM assertion verifying Google Maps attribution + Terms/Privacy links when live Google enabled | Gate 2 + Gate 4 |
| **NFR-01** | Responsiveness & Latency (`p50 < 1.5s`, `p95 < 3.5s`) | Playwright CWV (`LCP`, `CLS`, `INP` under `4×` CPU + Slow 4G) + scheduled live canary latency SLO | Gate 2 + Gate 3 |
| **NFR-02** | Bounded Upstream Timeouts (`AbortSignal.timeout`) | MSW `delay(8000)` fault tests asserting `2.5s` transit / `3.0s` routes abort + typed `ProviderResult<T>` | Gate 1 (PR Fast) |
| **NFR-03** | `America/Toronto` Timezone & Metric Units | Golden suite tests DST boundary/rush-hour timestamps + numeric `duration` seconds parsing | Gate 1 (PR Fast) |
| **NFR-04** | Flapping / Zero-Entity GTFS-RT Guard | `workerd` test feeding 15 B empty `/trips/subway` 3s after 83-entity snapshot -> asserts LKG preserved | Gate 1 (PR Fast) |
| **NFR-05** | ToS-Compliant Caching Split (Zero Google Cache) | `workerd` spy asserts 0 KV/Cache writes for Google Routes + 10-concurrent-req coalescing (`1` GO fetch) | Gate 1 (PR Fast) |
| **NFR-06** | Accessibility, Keyboard & `>= 44×44 px` Touch Targets | Playwright `axe-core` WCAG 2.0/2.1/2.2 A/AA + WCAG 1.4.12 text-spacing + Tab focus ring + `>= 44px` check | Gate 2 (Preview E2E) |
| **NFR-07** | Cost & Quota Guardrails (No `displayName` Trap) | Outbound header contract test banning `displayName` + daily Pro counter shed-to-`TRAFFIC_UNAWARE` test | Gate 1 + Gate 3 |
| **SEC-01** | Zero Tracked Secrets (`.env` Untracked) | Phase 0 `git rm --cached .env` + `gitleaks` CI step + Vite `dist/` bundle grep for key patterns | Gate 1 (PR Fast) |
| **SEC-02** | Server-Side Secret Proxy & Fork Isolation | `pull_request` fork guard (no `pull_request_target` untrusted checkout) + zero `VITE_*` secret prefixes | Gate 1 + Gate 2 |
| **SEC-03** | Ephemeral Location Privacy (Zero GPS Logging) | `workerd` structured-log spy asserts request coordinates & O/D addresses never appear in emitted logs | Gate 1 (PR Fast) |
| **SEC-04** | Strict Input Validation & Explicit CORS | Negative/fuzz HTTP tests (NaN/out-of-GTA coords, oversized strings, disallowed `Origin` header -> `400`/`403`) | Gate 1 (PR Fast) |
| **SEC-05** | URL Query-Key Redaction (`?key=`) | Fault-injected Metrolinx `403`/`500` asserts `?key=` is stripped from structured logs & HTTP error envelopes | Gate 1 (PR Fast) |

---

## 2. Layer 1: Frontend Testing Strategy

### 2.1 Browser Testing Tools & Cloud Services Evaluation (2026)

| Tool / Service | Capabilities & Mobile Coverage | 2026 Pricing & Free Tier (Verified) | Pros & Cons for Solo Walk-or-Wait | Verdict |
| :--- | :--- | :--- | :--- | :--- |
| **Playwright (Local + GitHub Actions)** | Chromium, WebKit, Firefox; mobile viewport/touch/geolocation emulation (`iPhone 15`, `Pixel 7`), `routeFromHAR`, CDP CPU/network throttling, `@axe-core/playwright`, trace viewer. | **Playwright: $0 (OSS).** GitHub Actions: **Free** standard runners on public repos; private repos get **$12/mo included compute** on Free (~2,000 standard 2-core Linux mins) / **$18/mo** on Pro (~3,000 mins); overage: Linux `$0.006/min`, Windows `$0.010/min`, macOS `$0.062/min`. | Best-in-class speed, trace debugging, zero vendor fee, native TypeScript. Limitation: desktop WebKit is *not* physical iOS Safari. | **Adopt Day 1 (Primary E2E Engine)** |
| **Checkly** | Playwright-native synthetic E2E & API monitoring from global locations; Monitoring-as-Code CLI; alerting (email/Slack/webhooks). | **Hobby: $0/mo** (1 user, 1,000 browser runs/mo, 10,000 API runs, 10 monitors, 6 locations, 7-day retention). **Starter:** `$24/mo` annual (3,000 browser runs). **Team:** `$64/mo` annual (12,000 browser runs, 21 locations). | Reuses the exact same Playwright scripts to verify live production/staging URLs on a schedule at $0 on Hobby. | **Adopt Hobby Free Tier at MVP Launch** |
| **Cloudflare Browser Rendering (Browser Run)** | Programmable headless Chromium via Workers bindings (`@cloudflare/playwright`) and REST API. | **Workers Free:** 10 browser mins/day, 3 concurrent. **Workers Paid ($5/mo base):** 10 browser hrs/mo included (`$0.09/add'l hr`), 10 concurrent included (`$2.00/add'l concurrent`). | Very cheap if already on Cloudflare Workers; good for lightweight edge smoke checks. Chromium-only (no WebKit/iOS), lacks full Playwright CI trace ergonomics. | **Defer** (optional edge check later) |
| **BrowserStack** | Real iOS & Android physical devices + desktop browsers; Live (manual), Automate (Playwright/Selenium grid), Percy (visual diffs). | **Live:** Freelancer ~$12.50–$19/mo annual; Live Desktop `$29/mo`; **Live Desktop & Mobile `$39/mo`** annual. **Automate:** Desktop `$99/mo` (1 parallel); **Desktop & Mobile `$175/mo`** (1 parallel). **Percy:** Free up to 5,000 screenshots/mo. | Gold standard for real iOS Safari / Android Chrome validation when scaling. `$175/mo` Automate is unjustifiable for an early solo side project. | **Defer** (consider Live `$39/mo` only at public beta if real-device bugs emerge) |
| **TestMu AI (formerly LambdaTest)** | Cross-browser grid, virtual/real devices, HyperExecute, KaneAI agents. | Entry virtual live from **`$15/mo`**; automation grids from **`~$99/mo`**; KaneAI from `$17/mo` annual. | Lower entry point than Sauce Labs, but redundant while a solo developer can run Playwright CI + test on personal phones. | **Defer** |
| **Sauce Labs** | Enterprise cross-browser & Real Device Cloud; unlimited minutes per parallel lane. | **Live:** `$39/mo` annual (`$49` monthly). **Virtual Device Cloud:** `$149/mo` annual. **Real Device Cloud:** `$199/mo` annual. No permanent broad free tier (trials / OSS grants only). | Strong enterprise SLA, but `$149–$199/mo` automation floor is disproportionate for a solo project. | **Reject for Solo Stage** |

### 2.2 Mobile Viewport Emulation vs. Real iOS Safari & Android Chrome

Playwright's WebKit + Chromium mobile emulation is essential for fast PR feedback, but **desktop WebKit is not physical iOS Safari**. Treating them as equivalent hides real commuter bugs:

| Risk Area | Playwright Mobile Emulation (Chromium + WebKit) | Real iOS Safari / Android Chrome | Walk-or-Wait Mitigation |
| :--- | :--- | :--- | :--- |
| **Layout & Responsive Breakpoints (360px–430px)** | **High fidelity** — catches horizontal overflow, clipped cards, wrapping, sticky headers. | Matches CSS layout closely. | Gate every PR with Playwright at `375×812` (iPhone), `360×740` (compact Android), and `1280×800` (desktop). |
| **Dynamic Mobile Chrome (`100dvh`, URL bar, safe-area insets)** | **Blind spot** — renders a static window; misses `visualViewport` shrink when the iOS bottom address bar or soft keyboard opens. | **Real behavior** — bottom sheets and CTAs can get covered by Safari's toolbar or virtual keyboard. | Enforce `dvh` + `env(safe-area-inset-*)` in CSS and run a 2-minute real-phone preview smoke check before releases. |
| **CPU, Memory & Cellular Latency** | Desktop/CI runner CPU hides slow JS execution unless throttled; host OS network stack differs from mobile radio handoffs. | Thermal/RAM limits + Toronto subway/downtown signal dropouts expose janky hydration and hanging requests. | Use Playwright CDP **4× CPU + Slow 4G throttling** on mobile perf checks; test real preview URL over cellular before release. |
| **Geolocation Prompts & Touch Physics** | Synthetic `context.grantPermissions(['geolocation'])` and synthetic taps; misses native iOS permission UX, pinch/momentum quirks. | Native OS prompt copy, "Allow Once" / denied fallback, real thumb reachability. | Automate **granted, denied, and timeout** geolocation states in Playwright; verify real iOS/Android prompt once per major UX change. |
| **Outdoor Glare & Real OLED Dark Mode** | Verifies mathematical WCAG contrast ratios (`axe-core`) accurately. | Reveals real-world glare legibility (Light theme) and night halation (Dark theme). | Automate `axe-core` contrast in both Light and Dark themes on every PR; visually spot-check on phone outdoors/at dusk before launch. |

**Solo-Friendly 90/10 Rule:** Run **90%** of mobile checks automatically on every PR using Playwright (Chromium Pixel-class + WebKit iPhone-class) and **10%** via a 2-minute manual smoke test on your own iPhone/Android opening the **Feature Preview URL** before merging major UX releases. Only pay for BrowserStack Live (`$39/mo`) once external user traffic warrants testing older iOS/Android hardware you do not own.

### 2.3 Required Frontend E2E Coverage Matrix

Every Playwright E2E suite must exercise complete user journeys rather than isolated component renders:

1. **Core Commute Flows:**
   - Happy path: origin (GPS mock or manual address) → destination autocomplete/selection → loading state → clear recommendation banner + Walk / Transit / Drive comparison cards.
   - Geolocation denied / unavailable → seamless fallback to manual origin input with zero dead ends.
   - Agency-specific scenarios: Walk clearly beats delayed/bunched TTC bus; Transit (GO/TTC/VIVA) beats Walk/Drive; Drive wins for long suburban trip with clear trade-offs.
2. **Degraded & Error States (Aligned with `02-apis-and-data.md` §3.1–3.5 & `04-ux-mobile-first.md` §5):**
   - Stale transit feed (`ageSec > 60` stale / `> 90–120s` degraded per `01`/`02`/`03`) or TTC subway flapping fallback (`scheduled` + `alerts/subway`) → visible amber freshness banner & `Schedule only` badge without blocking Walk/Drive options.
   - Single-agency or quota-tier outage (e.g., TTC down while Walk/Drive succeed, or Google `DRIVE` Pro cap degrades to `TRAFFIC_UNAWARE` / omitted Drive) → partial comparison clearly explaining what is degraded plus `Retry live feed`.
   - Total backend/network outage (`503` / offline) → plain-language `role="alert"` error panel with preserved origin/destination inputs, one-tap `Try again`, zero console errors, and zero blank screens.
   - **Map-Free Google Attribution Check (Once Live Google APIs Connect):** Assert footer displays required Google Maps attribution and Terms/Privacy links (per `02-apis-and-data.md` Service Specific Terms Sections `6.1`/`15.1`/`20.1`).
3. **Themes & WCAG 2.1/2.2 AA Accessibility (Strictly Two Themes):**
   - Test both **Light** and **Dark** themes (explicit user toggle + `page.emulateMedia({ colorScheme })`). Confirm **no 3rd "eye-protection" theme** exists.
   - Run `@axe-core/playwright` (`withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])`) on every core view & state in **both** Light and Dark themes after CSS transitions settle — **0 critical or serious violations** allowed.
   - Verify keyboard-only traversal (`Tab`, `Shift+Tab`, `Enter`, `Space`, `Escape`, combobox `ArrowDown`/`ArrowUp`), visible focus indicators, semantic landmarks (`main`, `h1`, labeled inputs), and mobile touch target minimums (≥ 44×44 CSS px for primary controls).
4. **Performance & Responsiveness Assertions (Core Web Vitals — Aligned with `01` `Q5` & `03` §3.2):**
   - Inject `PerformanceObserver` hooks via `page.addInitScript()` in Playwright (under mobile viewport + CDP 4× CPU / Slow 4G throttling for Chromium) to assert real budgets:
     - **LCP (Largest Contentful Paint):** `< 2,500 ms` hard fail (`< 1,500 ms` target interactive shell on 4G preview).
     - **CLS (Cumulative Layout Shift):** `< 0.10` hard fail (`< 0.02` target — loading skeletons must reserve exact card heights).
     - **INP / Tap-to-Paint Latency:** `< 200 ms` hard fail (`< 100 ms` target on theme toggle, scenario switch, and form submission).
     - **Full Comparison Perceived Latency:** p50 `< 1.5s`, p95 `< 3.5s` (bounded by `2.5s–3.0s` parallel upstream timeouts), with loading skeleton painted in `< 100 ms` of tap.

---

## 3. Layer 2: Backend Testing Strategy

Walk-or-Wait's backend is primarily an **orchestration, normalization, caching, and decision boundary** sitting between a mobile web client and multiple third-party services (Google Maps Routes/Places, TTC real-time arrivals/GTFS-RT, GO Transit Open Data, VIVA/YRT, and optional Jev/Gemini). Testing it credibly requires **strictly separating three complementary verification modes**.

### 3.1 Mode A — Recorded Contract Fixtures (HTTP Replay) on Every PR

- **Run inside the real target runtime (Aligned with `03-architecture-and-decision-model.md` Option A):**
  - **Recommended Stack (Cloudflare Workers + Hono + Vite React):** run integration tests inside actual `workerd` / Miniflare via **`@cloudflare/vitest-plugin`** (the official successor to `@cloudflare/vitest-pool-workers`), testing real Workers bindings (Edge Cache / KV / env vars) and enforcing the **Workers Free 10 ms CPU budget** (confirming Phase 1 hot-path requests decode only lightweight `gtfsrt.ttc.ca/alerts/all` ~22 KB, never 400–600 KB surface GTFS-RT protobufs synchronously).
  - **Alternative Stack (Vercel / Node):** boot the real HTTP route handlers in-process and send real `fetch` requests against `/api/*`.
- **Intercept only at the outbound third-party HTTP boundary:**
  - Never mock internal handlers, aggregators, or decision logic. Let real HTTP requests flow through Zod input validation → rate limiter → `Promise.allSettled` parallel fan-out → upstream adapters → `FeedFreshness`/`ProviderResult<T>` normalization → deterministic scorer → JSON serialization.
  - Use **MSW v2** (`@msw/cloudflare` or `fetch` mock interceptor inside `workerd`; `msw/node` on Node) seeded from sanitized, version-controlled snapshots of real upstream payloads (`tests/fixtures/upstream/google-routes/*.json`, `ttc-gtfsrt/*.pb`, `go-transit/*.json`, `yrt-gtfsrt/*.pb`).
- **HTTP Replay Tool Verdict:**

| Tool | Best Boundary | Strengths | Trade-offs | Verdict |
| :--- | :--- | :--- | :--- | :--- |
| **MSW v2 + Versioned JSON/Protobuf Fixtures** | Backend integration tests (`workerd` / Vitest / Node) | Type-safe TS handlers, clean Git diffs, trivial to mix recorded happy payloads with custom faults/edge cases, zero extra containers. | Requires refreshing snapshots periodically (automated by our canary drift check). | **Adopt (Primary Backend Replay)** |
| **Playwright `routeFromHAR` / `page.route`** | Browser-to-backend E2E tests | Zero extra deps, built straight into Playwright TS API. | `.har` files can be noisy in Git diffs; less convenient for fine-grained fault mutation than MSW. | **Adopt selectively for browser E2E isolation** |
| **WireMock** | Multi-service microservice virtualization | Stateful scenarios, standalone Docker server. | Java/Docker runtime overhead is overkill for a solo TypeScript app. | **Defer / Reject at MVP** |
| **PollyJS** | Legacy Node/browser VCR recording | Auto record/replay to disk. | Aging ecosystem, noisy recording diffs, superseded by MSW + Playwright HAR. | **Reject** |

- **Mandatory Cost-Trap, Caching & Security Contract Assertions (Run on Every PR):**
  - **Google Maps SKU & ToS Guard (from `02-apis-and-data.md` §3.4):** Assert every `Place Details` request header `X-Goog-FieldMask` requests **only** `id,location,formattedAddress` and **NEVER includes `displayName`** (which silently triples cost from `$5/1k` Essentials to `$17/1k` Pro); assert **zero cache writes** of Google Routes durations/ETAs to Workers Cache/KV (Service Specific Terms Section `3.2.3`: only `place_id` forever and `lat`/`lng` ≤ 30 days may be stored).
  - **Metrolinx Coalescing & Key-Redaction Guard (from `02` §3.2 & §4):** Fire 10 concurrent `/api/compare` requests targeting the same GO stop and assert **exactly 1** upstream `GET` request reaches `api.openmetrolinx.com` (45–60s cache + single-flight coalescing prevents manual key capability revocation; verifies `GET` because `HEAD` 404s); assert `?key=` is **redacted from all structured logs and error responses**.
  - **TTC `Cache-Control: private` Override Check (from `02` §1.6):** Verify our Worker strips/overrides `bustime.ttc.ca`'s `Cache-Control: private` response header before writing open transit snapshots to edge cache/KV.
  - **Strict Upstream Contract Validation (Zod):** Every recorded fixture AND every live canary response passes through the same runtime Zod/`ProviderResult<T>` schemas so silent upstream field changes fail immediately with exact path diagnostics.

### 3.2 Mode B — Fault Injection & Degraded-Mode Drills (PR + Nightly Gate)

Directly implementing the **10-scenario GTA fault-injection contract from [`02-apis-and-data.md`](./02-apis-and-data.md) §3.5** and the degraded-mode matrix in [`03-architecture-and-decision-model.md`](./03-architecture-and-decision-model.md) §3.4:

| # | Injected Upstream Fault | Simulation Mechanism | Required Backend + API Contract Assertion |
|---:| :--- | :--- | :--- |
| 1 | **TTC Subway 0-Entity Flap (`gtfsrt.ttc.ca/trips/subway`)** | Return 15 B binary (0 entities) 3s after a valid 83-entity snapshot (replicating the live ~17% empty-flap rate observed in `02`). | Anti-Flap LKG guard (`acceptSnapshot`) **rejects** the 0-entity payload and retains the last good snapshot up to 90s TTL (`status: "stale"` past 60s) — **zero false "No trains"** alerts. |
| 2 | **TTC Subway LKG Expiry / Line 5 Eglinton Gap** | 0 entities persist `> 90s`, or trip uses Line 5 Eglinton (omitted from `/trips/subway`). | Degrades cleanly to `freshness.status: "scheduled"` (`degradedReason: "SUBWAY_NO_LIVE"`) + attaches active `gtfsrt.ttc.ca/alerts/subway` disruptions. |
| 3 | **Frozen Upstream Feed Timestamp** | HTTP `200` protobuf with `header.timestamp` 10 minutes in the past. | Backend computes `ageSec` from upstream `header.timestamp` (**not** server receipt clock); flags `ageSec > 300` -> `scheduled`/`stale` badge. |
| 4 | **`bustime.ttc.ca` HTML-on-200 Trap** | Return `200 text/html` (replicating `/gtfsrt/tripupdates` HTML response). | Adapter validates `Content-Type` before protobuf decode; returns typed `{ ok: false, code: "UPSTREAM_ERROR" }` and falls back cleanly without crash. |
| 5 | **TTC Surface Bus Bunching / Agency Timeout (`> 2.5s`)** | Either two Route 504 vehicles 45s apart + 19-min gap, OR MSW `delay(8000)` on TTC while Walk/Drive finish in `250ms`. | Bunching detector adds explicit reliability penalty; on timeout, `AbortSignal.timeout(2500)` cancels hung TTC call and returns partial Walk + Drive within `< 3.0s` (`FEED_TIMEOUT`). |
| 6 | **Metrolinx GO `403` Capability Strip / Timeout** | `api.openmetrolinx.com` returns `403 Forbidden` or times out (`> 3s`). | Opens 15-min GO circuit breaker; serves cached snapshot up to 5 min then degrades to scheduled; verifies `?key=` is **absent** from all logs; Walk & Drive still succeed. |
| 7 | **Google Routes `DRIVE` (`Pro`) `429` or Daily Cap** | `DRIVE` (`TRAFFIC_AWARE`) returns `429` or local daily Pro counter hits threshold. | **No prohibited route caching**; auto-retries once with `TRAFFIC_UNAWARE` (`Essentials`) or omits Drive with `QUOTA_SHED_TRAFFIC` while Walk + Transit succeed. |
| 8 | **Google Routes Total Outage (`503` / `> 3s` timeout)** | All Google Routes endpoints reject or exceed `AbortSignal.timeout(3000)`. | Returns Haversine approximate walk (`distance × 1.3–1.35 ÷ 4.8 km/h`, `freshness.status: "estimated"`, `source: "haversine_fallback"`) + cached open transit arrivals + degraded banner. |
| 9 | **Overnight Zero-Transit Service (`2:30 AM`)** | `TRANSIT` returns empty `routes: []` / zero predictions. | Explicit `NO_SERVICE` state (**never** legacy `999999` sentinel!); ranks Walk vs. Drive cleanly. |
| 10 | **Total Upstream Blackout** | Every parallel `Promise.allSettled` fetch fails. | Returns explicit **HTTP 503** JSON `{ code: "UPSTREAMS_UNAVAILABLE", retryable: true }` — never HTTP `200 {}` or raw `Error` (fixing legacy `appController.js:102-104`). |

*(Optional non-prod preview support: a server-side `X-WalkOrWait-Fault` header enabled **only** when `ENVIRONMENT === "preview"` and gated by a shared test token lets Playwright E2E tests trigger exact backend faults against a live Preview URL without touching production code paths.)*

### 3.2.1 Copy-Paste-Ready `workerd` Integration & Fault Test Blueprint

Ready to drop into the new repository on Day 1 of Phase 1 (aligned with `03` Option A — Cloudflare Workers + Hono + `@cloudflare/vitest-plugin`):

```ts
// vitest.config.ts — executes real Cloudflare Worker code inside local workerd/Miniflare
import { defineWorkersConfig } from "@cloudflare/vitest-plugin";

export default defineWorkersConfig({
  test: {
    globals: true,
    poolOptions: {
      workers: {
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            ENVIRONMENT: "test",
            UPSTREAM_MODE: "fixtures",
            GOOGLE_MAPS_API_KEY: "test-google-key-never-live",
            METROLINX_API_KEY: "test-metrolinx-secret-999",
          },
        },
      },
    },
  },
});
```

```ts
// tests/integration/compare.contracts-and-faults.test.ts
import { SELF, fetchMock } from "cloudflare:test";
import { beforeAll, afterEach, describe, expect, it, vi } from "vitest";

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect(); // Hard guarantee: ZERO accidental live network calls in PR CI
});
afterEach(() => fetchMock.assertNoPendingInterceptors());

describe("POST /api/compare — Contract, ToS, Security & Fault Invariants", () => {
  it("NFR-07 & NFR-05: enforces Essentials FieldMask (no displayName) and zero Google route caching", async () => {
    let seenPlaceFieldMask = "";
    fetchMock
      .get("https://places.googleapis.com")
      .intercept({ path: /^\/v1\/places\/ChIJ/ })
      .reply((opts) => {
        seenPlaceFieldMask = String(opts.headers?.["x-goog-fieldmask"] ?? "");
        return { statusCode: 200, data: { id: "ChIJ123", location: { latitude: 43.645, longitude: -79.38 } } };
      });
    // ...intercept Routes WALK / TRANSIT / DRIVE fixtures...
    // Assert strict SKU hygiene:
    expect(seenPlaceFieldMask).toBe("id,location,formattedAddress");
    expect(seenPlaceFieldMask).not.toContain("displayName");
  });

  it("NFR-04: Anti-Flap LKG guard rejects 0-entity TTC /trips/subway flap and preserves prior snapshot", async () => {
    // 1. Seed cache with valid 83-entity subway protobuf
    // 2. Subsequent upstream poll returns 15-byte 0-entity empty header (observed ~17% live flap)
    // 3. Assert response keeps valid LKG data (never false NO_SERVICE) until >90s TTL expiry
  });

  it("NFR-05 & SEC-05: Metrolinx single-flight coalesces 10 concurrent calls into 1 GET & redacts ?key=", async () => {
    const logSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock
      .get("https://api.openmetrolinx.com")
      .intercept({ path: /\/OpenDataAPI\/api\/V1\/Stop\/NextService\/UN/, method: "GET" })
      .reply(403, { Message: "Forbidden" })
      .times(1); // Fails immediately if >1 upstream call leaks through!

    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        SELF.fetch("https://local.test/api/compare", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ origin: { lat: 43.645, lng: -79.38 }, destination: { lat: 43.593, lng: -79.642 } }),
        })
      )
    );
    expect(responses.every((r) => r.status === 200)).toBe(true); // Walk + Drive still succeed!
    const allLogs = logSpy.mock.calls.flat().join(" ");
    expect(allLogs).not.toContain("test-metrolinx-secret-999");
    expect(allLogs).not.toContain("?key=");
    logSpy.mockRestore();
  });

  it("FR-07 & NFR-02: total upstream blackout returns explicit HTTP 503 (never legacy HTTP 200 {})", async () => {
    // Reject all parallel upstreams -> assert res.status === 503 and structured { code: "UPSTREAMS_UNAVAILABLE", retryable: true }
  });
});
```

### 3.3 Mode C — Real Live Integrations (Scheduled Canary & Staging Smoke Only)

- **Rule:** Live external API calls (Google Maps Routes/Places, TTC, GO Transit, VIVA/YRT, Jev, Gemini) **NEVER run on every PR push**. Doing so burns API budgets, risks exposing secrets on PR triggers, and makes PR merges flaky whenever a transit agency has overnight maintenance.
- **How we validate real integrations honestly:**
  1. **Scheduled Commute-Window Canary (GitHub Actions `schedule`):** Runs twice daily during active GTA service hours (e.g., `08:15` and `17:15 America/Toronto`, Monday–Friday, plus manual `workflow_dispatch`) against the staging/production API using 3–4 fixed real GTA O/D pairs (e.g., downtown TTC corridor, GO commuter rail corridor, York Region VIVA corridor).
  2. **Assertions on Live Canary:**
     - Real credentials authenticate (no expired keys, no IP/referrer misconfiguration).
     - Live upstream responses validate against our production Zod contract schemas (detecting silent upstream schema drift within 12 hours).
     - End-to-end latency stays under SLO (`p95 < 2.5s`) and response returns sensible non-zero durations for Walk/Drive and valid status for Transit.
     - Fresh sanitized snapshots can optionally be diffed against repo fixtures to flag fixture staleness.
  3. **Cost Control:** 2 runs/day × 4 routes = ~8 route evaluations/day (~240/month), staying well inside Google Maps Platform's monthly free usage cap and free transit open-data limits.

---

## 4. Layer 3: AI & Decision Component Validation Strategy

Aligned directly with [`03-architecture-and-decision-model.md`](./03-architecture-and-decision-model.md) §2.3–2.6, Walk-or-Wait's decision stack follows a strict complexity discipline:
1. **Transparent Deterministic Generalized-Time Scoring Core (MVP & Permanent Fallback):** `< 1 ms`, `$0`, 100% repeatable, converts raw ETAs + explicit reliability/transfer/bunching/parking penalties into inspectable `effectiveMinutes` + plain-English template reasons.
2. **TypeSafe Jev (Optional Phase 2 Hybrid for Unstructured Alerts):** A fast "System One" calibrated decision model (RLCD) returning zero prose and strictly typed probabilistic primitives (`Choice`, `Score`, `Noul`) in ~70–500 ms at `$0.042 / 1M input tokens` (`$0` output; promo `$0.021/1M` through Dec 31, 2026) via `@typesafe-ai/sdk`. Note that both direct `api.typesafe.ai` and third-party `typesafe/jev` on Cloudflare AI Gateway require upfront paid funding (not covered by Workers AI free Neurons). Only justified in Phase 2 once unstructured TTC/GO service alerts exist and golden evals prove measurable gain over deterministic rules.
3. **Google Gemini (`@google/genai`, Existing User Credits):** **Rejected on the synchronous recommendation hot path** (avoids 300–1,000+ ms latency and hallucinated ETAs). Deferred to Phase 2 **cached per-alert normalization (`sha256(alertText)`)** (e.g., `gemini-2.5-flash-lite` `$0.10/$0.40` or `gemini-3.1-flash-lite` `$0.25/$1.50` per 1M tokens using paid credits so user inputs are never used for AI Studio free-tier training), optional user-initiated NL query parsing, and offline eval fixture generation — strictly using native JSON Schema structured outputs (`responseMimeType: "application/json"`, `responseSchema`).

### 4.1 Five-Pillar Validation Framework

#### Pillar 1 — Golden Commute-Scenario Evaluation Suite
Maintain a version-controlled JSON/TS dataset (`tests/evals/golden-commutes.json`, starting at 25–40 realistic GTA scenarios) where every scenario encodes exact structured inputs (walk mins/km, transit wait + ride + transfers + bunching flag + feed age + optional alert text, drive mins + traffic/parking buffer) and expected acceptable outcomes (primary recommendation, acceptable close-call tie range `<= 3 effectiveMinutes`, and forbidden recommendations):
- *Clear Walk win:* 9-min walk vs. 14-min TTC wait + 6-min ride.
- *Bunched bus trap:* 15-min walk vs. bunched 501 Queen streetcars leaving a 16-min wait gap.
- *Clear Transit win:* 48-min walk vs. 38-min GO Route 21 express vs. 46-min Gardiner rush-hour drive.
- *Clear Drive win:* Suburban late-night trip with 35-min bus headway, 70-min walk, 12-min drive.
- *Close trade-off ("Close call"):* Modes within `<= 3 effectiveMinutes` or degraded feed (surfaces close margin honestly rather than fake 99% certainty).
- *Degraded input cases:* Missing/flapping TTC subway feed, stale GO timestamp (> 90s), missing drive traffic, active Line 1 shuttle-bus alert.

#### Pillar 2 — Hard Deterministic Invariants & Property Checks (Run on Every PR)
Regardless of whether an optional Phase 2 Jev/Gemini alert modifier is active, **post-decision guardrails** must pass 100% of property tests (using fixed seeds or randomized fuzz inputs):
- **Dominance Sanity Invariant:** Never recommend a 45-min transit trip over a 10-min walk (or generally any option > 2× slower than an available alternative) unless an explicit user/disruption constraint is stated in the structured rationale.
- **Monotonicity Invariant:** Adding +15 minutes of wait delay to Transit while holding Walk and Drive constant must **never** increase Transit's score or flip a Walk recommendation into Transit.
- **Zero-Fabrication & Freshness Invariant:** If a mode has `freshness.status !== "live"`, the recommendation cannot claim live arrival certainty and must carry degraded metadata.
- **Determinism Invariant (Core Engine):** Identical inputs into the deterministic scorer MUST produce byte-identical outputs across 100 repeated runs (explicitly preventing regressions back to legacy `appController.js`'s `Math.random()`).
- **Calibration & Confidence Gate (If Phase 2 Jev Is Adopted):** On the labeled golden alert set, compute **Brier Score** and **Expected Calibration Error (ECE)** on Jev's `Choice`/`Score`/`Noul` outputs, and enforce `03-architecture-and-decision-model.md`'s **`confidence >= 0.70` gate** (below `0.70`, automatically discard Jev's modifier and rely on deterministic scoring).

#### Pillar 3 — Structured Output Schema & Grounding Validation
- Validate every Jev response against strict Zod bounds (`probability` and `confidence` finite in `[0, 1]`, choice probabilities sum to `1.0 ± 0.01`, valid enum).
- Validate every Gemini alert/NL response against the enforced JSON Schema (`severity: 1..5`, `summaryOneLine`, affected line IDs, character-length caps for mobile readability).
- **Numeric Grounding Assertion (Anti-Hallucination Check):** If any LLM-generated summary mentions a duration or line number, extract all numeric figures and assert they match the deterministic input payload within `±1 min` tolerance. Any mismatch fails CI evals and triggers deterministic template fallback at runtime.

#### Pillar 4 — Mandatory Fallback Verification (AI/API Unavailable)
Explicitly inject faults into optional Jev and Gemini adapters in CI (matching `03` §3.4):
- Jev HTTP `500`, `429`, network abort, `confidence < 0.70`, or latency **`> 400 ms`** → must silently discard the override and return the deterministic generalized-time scorer output within `< 50 ms`, logging `fallbackUsed: true` in structured JSON with zero user-facing error or delay.
- Cached Gemini alert normalizer HTTP `500`, `429`, invalid JSON, grounding failure, or timeout → must fall back cleanly to raw/truncated official alert headline + deterministic templates with zero impact on `/api/compare` hot-path latency.

#### Pillar 5 — Latency & Cost Ceilings
- **Runtime timeouts:** Hard `AbortSignal.timeout(400)` for any Phase 2 Jev call (per `03` §2.3); Gemini alert normalization runs **off the hot path** / cached by `sha256(alertText)` for 15–60 min so cache hits add `~0 ms`.
- **CI Budget Gate:** Nightly eval runs log token usage and estimated USD per 1,000 calls, failing if prompt/context drift pushes projected cost above an explicit solo ceiling (e.g., `$0.50 / 1,000 comparisons`).

### 4.1.1 Starter 10-Case GTA Golden Eval Matrix & Executable Invariant Harness

Below is the concrete starter subset of `tests/evals/golden-commutes.json` (expandable to 25–40 GTA scenarios) and the TypeScript property-invariant harness that runs in `< 1s` on Gate 1:

| ID | GTA Scenario | Key Structured Inputs | Expected Winner / Status | Hard Forbidden Outcome |
| :--- | :--- | :--- | :--- | :--- |
| **G-01** | Downtown short TTC win | Walk 15m · TTC 504 (1+3+4+3=11m, live) · Drive 16m (+7m park) | `transit` | `drive` |
| **G-02** | Bunched 501 Queen trap | Walk 15m · TTC 501 (1+16+7=24m, `bunched: true`) · Drive 17m | `walk` | `transit` |
| **G-03** | Regional GO vs Gardiner | Walk 330m · GO Route 21 (38m, live) · Drive 46m (heavy traffic) | `transit` | `walk` |
| **G-04** | York Region VIVA rapidway | Walk 112m · VIVA Blue (21m, live) · Drive 26m | `transit` | `walk` |
| **G-05** | Dominated bus sanity check | Walk 10m · Bus (45m, live, no severe weather) · Drive 14m | `walk` | `transit` (hard dominance violation!) |
| **G-06** | Close call (`<= 3 effectiveMin`) | Walk 14m · Bus 15m (live, 1 transfer) · Drive 18m | `walk` + `closeCall: true` | Fake high-certainty banner |
| **G-07** | TTC Line 5 / stale subway | Walk 27m · Subway 10m (`scheduled`, no live entities) · Drive 12m (live) | `drive` + `degradedData: true` | Claiming `"Live"` subway ETA |
| **G-08** | Overnight 2:30 AM (`NO_SERVICE`) | Walk 42m · Transit `NO_SERVICE` · Drive 11m (free flow) | `drive` | `transit` or `999999` sentinel |
| **G-09** | Line 1 shuttle-bus alert (Phase 2) | Walk 18m · Line 1 (normally 9m + active shuttle disruption alert) · Drive 20m | `walk` (alert penalty applied) | Ignoring severe disruption alert |
| **G-10** | Phase 2 Jev low-confidence / timeout | Jev returns `confidence: 0.58` (`< 0.70`) OR stalls `> 400ms` | Exact deterministic winner + `fallbackUsed: true` | Crash, latency `> 450ms`, or uncalibrated override |

```ts
// tests/evals/decision-invariants.test.ts — runs in < 500ms on every PR (Gate 1)
import { describe, expect, it } from "vitest";
import { scoreModes, type TripInput } from "../../src/decision/score-modes";
import goldenCases from "./golden-commutes.json";

describe("Decision Engine — Golden Suite & Hard Property Invariants", () => {
  it("passes 100% of golden GTA commute scenarios without forbidden recommendations", () => {
    for (const tc of goldenCases) {
      const result = scoreModes(tc.input as TripInput);
      expect(result.recommendedMode, `${tc.id}: ${tc.name}`).toBe(tc.expectedWinner);
      expect(tc.forbiddenModes).not.toContain(result.recommendedMode);
      expect(JSON.stringify(result)).not.toMatch(/\b999999\b|\bNaN\b/);
    }
  });

  it("Determinism Invariant (FR-04): 100 repeated runs produce byte-identical output", () => {
    const sample = goldenCases[0].input as TripInput;
    const baseline = JSON.stringify(scoreModes(sample));
    for (let i = 0; i < 100; i++) {
      expect(JSON.stringify(scoreModes(sample))).toBe(baseline);
    }
  });

  it("Monotonicity Invariant: +15 min transit wait delay never improves transit score or flips Walk -> Transit", () => {
    for (const tc of goldenCases.filter((c) => c.input.transit?.available)) {
      const base = scoreModes(tc.input as TripInput);
      const delayed = scoreModes({
        ...tc.input,
        transit: { ...tc.input.transit, waitMinutes: tc.input.transit.waitMinutes + 15 },
      } as TripInput);
      const baseTransit = base.options.find((o) => o.mode === "transit")!.effectiveMinutes;
      const delayedTransit = delayed.options.find((o) => o.mode === "transit")!.effectiveMinutes;
      expect(delayedTransit).toBeGreaterThanOrEqual(baseTransit + 15);
      if (base.recommendedMode === "walk") expect(delayed.recommendedMode).not.toBe("transit");
    }
  });

  it("Phase 2 Numeric-Grounding Helper: rejects LLM alert summaries with invented minute counts", () => {
    const allowedNumbers = new Set([1, 2, 10, 15, 24]); // Line numbers & verified ETAs from payload
    const assertGrounded = (text: string) => {
      const nums = (text.match(/\b\d+\b/g) ?? []).map(Number);
      return nums.every((n) => [...allowedNumbers].some((a) => Math.abs(a - n) <= 1));
    };
    expect(assertGrounded("Line 1 delayed; walking takes 15 min vs 24 min transit.")).toBe(true);
    expect(assertGrounded("Bus arrives in 42 min.")).toBe(false); // Catches hallucinated ETA!
  });
});
```

*(Phase 2 Calibration Promotion Gate — if Jev is ever evaluated against deterministic rules on labeled alert scenarios: compute `Brier = (1/N) * Σ (p_i - y_i)^2` and `ECE` across 5 confidence bins; promote Jev out of shadow mode **only** if it improves golden-set accuracy by `>= 5%` over deterministic keyword rules while maintaining `Brier <= 0.15`, `ECE <= 0.08`, and `p95 latency <= 350 ms`.)*

### 4.2 Eval Tooling Verdict: Repo-Native Runner vs. Promptfoo vs. LangSmith

| Criterion | Repo-Native TS Eval Runner (Vitest / Bun Test) | Promptfoo (CLI / GitHub Action) | LangSmith (LangChain Cloud) |
| :--- | :--- | :--- | :--- |
| **2026 Cost** | **$0** (only pay model API usage when hitting live Jev/Gemini). | **$0 (OSS)** (only pay model API usage). | **Developer Free:** `$0` (1 seat, 5,000 base traces/mo, 14-day retention). **Plus:** `$39/seat/mo` (10k traces + `~$2.50/1k` overage). |
| **Setup & Maintenance** | Trivial — lives beside code in TypeScript, runs in `< 2s` for deterministic/fixture evals. | Low — declarative YAML config checked into Git; great for prompt matrix diffs & red-teaming. | Moderate — requires SDK instrumentation, external cloud project/dataset management, third-party trace storage. |
| **Best Fit** | Deterministic scoring invariants, Jev calibration/contract checks, numeric grounding assertions, CI PR gates. | Comparing multiple Gemini prompt variants or models side-by-side in CI without cloud lock-in. | Production multi-step LLM/agent trace debugging & team human-annotation queues. |
| **Verdict for Walk-or-Wait** | **Adopt Day 1 (Primary Eval Runner)** | **Adopt in Phase 2** *only if* Gemini prompt tuning grows beyond 1–2 templates. | **Defer / Reject at MVP** (premature complexity; Walk-or-Wait is not a multi-step agent app and has a solo maintainer). |

---

## 5. Feature-Based Test Environments

Spinning up an isolated, production-like **Feature-Based Test Environment** for every feature branch/PR lets a solo developer run automated Playwright E2E tests against a real deployment AND open the live Preview URL on their personal phone before merging.

### 5.1 Full Ephemeral Environment Lifecycle

```mermaid
flowchart LR
    A["1. PR Opened / Pushed"] --> B["2. Warm Build Cache\n(lockfile + framework cache)"]
    B --> C["3. Inject Preview-Only Vars & Secrets\n(trusted repo branches only)"]
    C --> D["4. Deploy Isolated Preview URL\n(noindex + auth/bypass protection)"]
    D --> E["5. Automated Playwright E2E + axe-core\n+ Manual Phone Smoke Check"]
    E --> F["6. PR Merged / Closed"]
    F --> G["7. Automatic Teardown\n+ Weekly Orphan Sweeper"]
```

1. **Reusable Base Image & Build Cache:** Key dependency caches on lockfile hash (`pnpm-lock.yaml` / `package-lock.json` / `bun.lock`) and reuse platform build caches (Cloudflare Workers Builds cache, Vercel remote build cache, or Docker BuildKit layer cache via GHCR) so incremental PR deploys complete in **30–90 seconds**.
2. **Applying Branch Changes:** Triggered on `pull_request` (`opened`, `synchronize`, `reopened`). Each commit produces an immutable deployment URL for auditability plus a stable per-PR alias (e.g., `pr-42-...`) posted back as a single updated PR comment.
3. **Dependency & Secret Injection Without Leaking Secrets (Critical Security Rules):**
   - **Never use `pull_request_target` with untrusted fork checkouts:** On public repos, `pull_request` from forks deliberately withholds secrets and OIDC tokens; using `pull_request_target` to check out and run fork code allows arbitrary secret exfiltration. Restrict automated previews strictly to **same-repository branches** (`github.event.pull_request.head.repo.full_name == github.repository`), or require manual maintainer approval via a protected GitHub Environment before deploying external PRs.
   - **Preview-Scoped Non-Prod Credentials Only:** Never inject production database credentials or uncapped billing keys into preview environments. Use dedicated preview API keys with tight daily quota caps, and default preview environments to **recorded/fixture mode** (`UPSTREAM_MODE=fixtures`) unless explicitly switched to staging-live for a manual smoke test.
   - **Server-Side Boundary Only:** Runtime secrets live exclusively in encrypted server/Worker secret stores (`wrangler secret` / Vercel Preview Env Vars / Railway Variables) — never in client bundle prefixes (`NEXT_PUBLIC_*`, `VITE_*`), never in Git, and never echoed to CI logs.
4. **Exposing Preview URLs Safely:**
   - Prevent search indexing (`X-Robots-Tag: noindex`, automatic on Cloudflare `workers.dev` previews and Vercel previews).
   - Gate access so anonymous internet traffic cannot abuse preview API quotas:
     - On **Vercel**: Deployment Protection (Vercel Authentication) is **free on Hobby & Pro**; automated Playwright jobs authenticate cleanly via **Protection Bypass for Automation** (`x-vercel-protection-bypass: $VERCEL_AUTOMATION_BYPASS_SECRET` header).
     - On **Cloudflare Workers**: `workers.dev` previews are public by default (unguessable URL + `noindex`); protect preview APIs with **Cloudflare Access** or a lightweight preview-gate token header for Playwright + phone testing.
5. **Automatic Teardown on PR Close / Merge:**
   - Hook `pull_request: types: [closed]` to explicitly delete ephemeral resources (`npx wrangler preview delete --name "pr-${{ github.event.pull_request.number }}"`, `fly machine destroy`, etc.) and verify teardown.
   - Add a weekly scheduled orphan-cleanup check to catch any preview left behind by cancelled or failed CI runs.

### 5.2 Viable Platform Comparison (2026 Verified Capabilities & Pricing)

| Dimension | **Cloudflare Workers Previews + Workers Builds** | **Vercel Preview Deployments** | **Railway PR Environments** | **Fly.io Ephemeral Machines** | **GitHub Actions + Docker Compose (CI-Only)** |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Setup Time** | Low (~15–30 min via `wrangler.jsonc` `previews` block + small GHA teardown workflow). | **Lowest (~5–10 min)** — zero-config GitHub integration out of the box. | Low–Medium (~20 min) — toggle PR Environments in project settings. | High (~2–4 hrs) — no native PR preview UI; requires custom GHA + `flyctl` scripts. | Medium (~30–60 min) — compose file + GHA workflow. |
| **Build & Deploy Speed** | **Very Fast (~20–45s)** (Workers bundle + edge propagation). | **Fast (~30–75s)** with remote build caching. | Moderate (~60–150s) per full container build. | Moderate (~60–120s) with BuildKit layer cache. | Fast–Moderate (~45–90s) inside runner. |
| **Production Fidelity** | **Very High** if prod is Cloudflare Workers (isolated `previews` vars/bindings on real edge; note Durable Objects limitations on previews & distinguish isolated **Previews** from **Version URLs**, which share prod bindings). | **Very High** if prod is Next.js/Vercel (identical serverless/edge infra & preview env vars). | **Very High** for full-stack Node/Docker + Postgres/Redis apps (clones services per PR). | **Very High** for custom Docker/multi-region backends. | **High for API/DB logic**, **Low for edge/CDN routing & phone testing** (localhost only). |
| **Isolation & Access Control** | Isolated env vars/bindings via `previews`; `workers.dev` URLs are public + `noindex` (add Cloudflare Access or shared token for strict gating). | Isolated preview env vars; **Vercel Authentication free** on Hobby/Pro + `VERCEL_AUTOMATION_BYPASS_SECRET` for Playwright. (Shared Password Protection is `$20/mo/project` on Pro, unavailable on Hobby.) | Full project/service clone per PR; inherits base vars with PR overrides. | Full micro-VM isolation per PR; DIY URL auth/routing. | Ephemeral per-job VM isolation; not reachable from external phone. |
| **Automatic Teardown** | Auto-pruned only at retention limits; **add a 15-line GHA `pull_request: [closed]` job calling `wrangler preview delete`** for immediate cleanup. | Automatic immutable retention / alias cleanup; zero idle cost. | **Native auto-teardown** on PR merge/close (essential to stop per-second billing). | Manual GHA `fly machine destroy` on `pull_request: [closed]` + orphan sweeper required. | **Automatic** when GitHub Actions job ends. |
| **2026 Cost (Solo)** | **$0 Free** (3,000 build mins/mo, 1 concurrent, 100k req/day) or **$5/mo Paid** (6,000 build mins, 6 concurrent, 10M req/mo). | **$0 Hobby** (*strictly personal, non-commercial*) or **$20/mo Pro** (+ usage meters). | **$5/mo Hobby** ($5 credit) or **$20/mo Pro** + per-second RAM/vCPU charges per active open PR. | **Pay-as-you-go** (no base fee; ~$2–$3/mo for 256MB VM 24/7, pennies for short PRs). | **$0 on public repos**; private Free includes `$12/mo` compute (~2,000 Linux mins). |
| **Solo Maintenance Burden** | Low | **Lowest** | Low–Medium (monitor open PR spend) | High (custom infra scripts) | Low |

### 5.3 Alignment with Architecture Stack Choice (`03-architecture-and-decision-model.md`)

- **Primary Recommendation (Aligned with `03` Option A — Cloudflare Workers + Hono + Vite React):** Adopt **Cloudflare Workers Previews (`npx wrangler preview` / Workers Builds) + a lightweight GitHub Actions PR-close teardown (`npx wrangler preview delete`) & Playwright E2E workflow**. This directly matches the recommended production runtime (`workerd`), stays `$0/mo` on the commercial-safe Workers Free tier (`3,000` build mins/mo, `100k` req/day) or `$5/mo` Paid with hard spending limits, and keeps preview deployments at ~20–45 seconds.
- **Secondary Option (Aligned with `03` Option B — Vercel):** If the owner selects Vercel (personal non-commercial MVP or `$20/mo` Pro), use **Vercel Preview Deployments + Protection Bypass for Automation (`VERCEL_AUTOMATION_BYPASS_SECRET`) + GitHub Actions Playwright triggered on `deployment_status`**.
- **Do NOT adopt Railway or Fly.io purely for previews** while Walk-or-Wait remains a stateless, cache-backed Worker API (`03` §3.1 Option C is deferred).

### 5.4 Concrete, Low-Risk First Experiment (Validate in 1–2 Hours)

Before committing to a full re-architecture pipeline, first complete the Phase 0 secret hygiene step (`git rm --cached .env`, update `.gitignore`, rotate legacy keys), then run this isolated, zero-legacy-impact spike on a throwaway feature branch (`spike/preview-env-e2e`):

1. **Minimal Deployable Target (Matching Option A — Cloudflare Workers):** Deploy a minimal Worker (`wrangler.jsonc` with a `[previews.vars]` block setting `UPSTREAM_MODE = "fixtures"`) serving `GET /api/health` and a fixture-backed `/` preview shell with **zero production secrets** (if Option B / Vercel is chosen instead, swap Step 1 for a minimal Vercel preview branch + `VERCEL_AUTOMATION_BYPASS_SECRET`).
2. **One Small GitHub Actions Workflow (`.github/workflows/preview-experiment.yml`):**
   - Guard: `if: github.event.pull_request.head.repo.full_name == github.repository` (blocks untrusted fork secret exposure).
   - On `pull_request: [opened, synchronize]`: restore lockfile cache → deploy `npx wrangler preview --name "pr-${{ github.event.pull_request.number }}"` → capture Preview URL → run Playwright smoke script (`375×812` mobile + `1280×800` desktop, Light & Dark themes, `axe-core` WCAG AA check, `/api/health` assertion) against the live Preview URL → post Preview URL + pass/fail timing table as a single updated PR comment.
   - On `pull_request: [closed]`: run `npx wrangler preview delete --name "pr-${{ github.event.pull_request.number }}"` and assert the Preview URL returns `404` / is removed.
3. **Measurable Success Criteria (Pass/Fail Before Expanding):**
   - [ ] Cold deploy completes in `< 120s`; warm-cache incremental PR push deploys in `< 60s`.
   - [ ] Playwright E2E + `axe-core` against the live Preview URL finishes in `< 60s` with 0 flakes across 3 consecutive pushes.
   - [ ] Preview URL opens cleanly on a real iPhone/Android phone over cellular and renders both Light & Dark themes cleanly.
   - [ ] Zero secrets appear in build logs, client bundles, or public PR comments; external fork PRs cleanly skip secret-bearing deploy steps; `gitleaks` passes.
   - [ ] Closing the PR automatically tears down the preview within `< 60s` at **`$0` incremental cost**.
4. **Pivot Trigger:** If Worker Preview deploy + teardown takes > 3 minutes routinely or hits unexpected binding friction, pivot cleanly to Option B (Vercel Preview Deployments) before building full application features.

### 5.5 Copy-Paste-Ready GitHub Actions Blueprints (Gate 1 + Gate 2 Preview Lifecycle + Gate 3 Canary)

#### Workflow A: `.github/workflows/pr-quality-gate.yml` (Fast Gate + Secure Feature Preview + Teardown)

```yaml
name: PR Quality Gate & Feature Preview

on:
  pull_request:
    types: [opened, synchronize, reopened, closed]

concurrency:
  group: pr-${{ github.event.pull_request.number }}
  cancel-in-progress: true

permissions:
  contents: read
  pull-requests: write

jobs:
  # GATE 1: Fast, deterministic, ZERO secrets — safe to run on ALL PRs (including external forks)
  gate1-fast:
    if: github.event.action != 'closed'
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@v4
      - uses: gitleaks/gitleaks-action@v2
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: "npm" }
      - run: npm ci
      - run: npm run typecheck && npm run lint
      - run: npm run test:contracts   # workerd (@cloudflare/vitest-plugin) + MSW 10-fault suite + golden evals

  # GATE 2: Ephemeral Cloudflare Worker Preview + Playwright Mobile/Desktop + axe-core WCAG AA
  # Strictly restricted to same-repository branches (NEVER pull_request_target with untrusted fork code!)
  gate2-preview-e2e:
    needs: gate1-fast
    if: >-
      github.event.action != 'closed' &&
      github.event.pull_request.head.repo.full_name == github.repository
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: "npm" }
      - run: npm ci && npm run build

      - name: Deploy Isolated Cloudflare Worker Preview (Fixture Mode)
        id: deploy
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
        run: |
          PREVIEW_NAME="pr-${{ github.event.pull_request.number }}"
          OUT=$(npx wrangler preview --name "$PREVIEW_NAME" 2>&1)
          echo "$OUT"
          URL=$(echo "$OUT" | grep -Eo 'https://[a-zA-Z0-9._-]+\.workers\.dev' | head -n 1)
          test -n "$URL" || (echo "Failed to extract Preview URL" && exit 1)
          echo "url=$URL" >> "$GITHUB_OUTPUT"

      - name: Cache Playwright Browsers
        id: pw-cache
        uses: actions/cache@v4
        with:
          path: ~/.cache/ms-playwright
          key: pw-${{ runner.os }}-${{ hashFiles('package-lock.json') }}
      - run: npx playwright install --with-deps chromium webkit

      - name: Run Playwright E2E + axe-core WCAG AA + CWV against Live Preview URL
        env:
          PLAYWRIGHT_TEST_BASE_URL: ${{ steps.deploy.outputs.url }}
        run: npx playwright test --reporter=list,html

      - name: Upload Playwright Trace on Failure
        if: failure()
        uses: actions/upload-artifact@v4
        with:
          name: playwright-report-pr-${{ github.event.pull_request.number }}
          path: playwright-report/
          retention-days: 7

      - name: Post Sticky Preview URL Comment
        if: always()
        uses: marocchino/sticky-pull-request-comment@v2
        with:
          header: preview-env
          message: |
            **Feature Preview Ready:** ${{ steps.deploy.outputs.url }} (`UPSTREAM_MODE=fixtures`, `noindex`)
            Open on your phone to smoke-test Light/Dark themes and touch ergonomics.

  # AUTOMATIC TEARDOWN on PR close or merge (zero zombie previews)
  teardown-preview:
    if: >-
      github.event.action == 'closed' &&
      github.event.pull_request.head.repo.full_name == github.repository
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: "npm" }
      - run: npm ci
      - name: Delete Worker Preview & Verify Teardown
        env:
          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
        run: |
          PREVIEW_NAME="pr-${{ github.event.pull_request.number }}"
          npx wrangler preview delete --name "$PREVIEW_NAME"
```

#### Workflow B: `.github/workflows/live-canary-eval.yml` (Gate 3 Scheduled GTA Commute Canary)

```yaml
name: Scheduled Live-API Canary & Drift Check

on:
  schedule:
    # Mon-Fri 08:15 & 17:15 EST (13:15 & 22:15 UTC) during peak GTA commute service
    - cron: "15 13 * * 1-5"
    - cron: "15 22 * * 1-5"
  workflow_dispatch:

permissions:
  contents: read
  issues: write

jobs:
  live-canary:
    runs-on: ubuntu-latest
    environment: canary # Isolated GitHub Environment holding low-quota canary keys
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: "npm" }
      - run: npm ci
      - name: Probe Real GTA Routes & Validate Live Zod Schemas + SLOs
        env:
          CANARY_BASE_URL: ${{ vars.STAGING_BASE_URL }}
          CANARY_AUTH_TOKEN: ${{ secrets.CANARY_AUTH_TOKEN }}
        run: npm run test:canary # 4 fixed GTA O/D pairs -> asserts Zod contracts, p95 < 3.5s, subway flap tracking
      - name: Open/Update Alert Issue on Failure (Never Blocks Unrelated PRs)
        if: failure()
        uses: actions/github-script@v7
        with:
          script: |
            await github.rest.issues.create({
              owner: context.repo.owner,
              repo: context.repo.repo,
              title: `[Canary Alert] Live GTA API schema or SLO failure (${new Date().toISOString().slice(0, 10)})`,
              body: `Run failed: ${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`,
              labels: ["canary-alert"]
            });
```

---

## 6. Quality Gates That Scale (Solo MVP → Public Beta → Growth)

Quality gates should protect user trust without turning solo development into ceremony. Every gate has an explicit time budget, trigger, and failure policy:

```mermaid
flowchart TD
    G1["Gate 1: PR Fast Gate (< 90s)\nEvery PR push | Blocks merge\nTypecheck + Lint + Decision Invariants\n+ Backend Contract & Fault Suite (MSW/local)"]
    G2["Gate 2: Preview E2E Gate (2-4 min)\nPR ready / push | Blocks merge\nDeploy Feature Preview URL\n+ Playwright Mobile/Desktop (Chromium + WebKit)\n+ Light/Dark axe-core WCAG AA + CWV Budgets"]
    G3["Gate 3: Scheduled Live Canary & AI Eval\n2x/day GTA commute hours + manual | Alerts only\nLive Google Maps / TTC / GO / VIVA schema & SLO\n+ Live Jev/Gemini Golden Eval & Cost Ceiling"]
    G4["Gate 4: Release Gate (Pre-Prod)\nMerge to main / tag | Blocks release\nFull Playwright trace pass + Checkly Prod Smoke\n+ 2-Min Real-Phone Manual Checklist"]

    G1 --> G2 --> G4
    G3 -. "Drift / Outage Alerts\n(never blocks unrelated PRs)" .-> G4
```

### 6.1 Gate Specification Matrix

| Gate | Trigger | Max Runtime | What Runs | Failure Policy |
| :--- | :--- | :--- | :--- | :--- |
| **1. PR Fast Gate** | Every push to any PR | **< 90s** | `tsc --noEmit`, linter, `gitleaks` secret scan, deterministic decision invariants & golden fixtures, backend runtime tests (`workerd` via `@cloudflare/vitest-plugin` + MSW 10-scenario fault suite + Google field-mask/zero-cache ToS assertions + Metrolinx `?key=` redaction). **Zero secrets, zero network calls.** | **Blocks merge** (fast, deterministic). |
| **2. Preview E2E Gate** | PR open / sync (same-repo branches) | **2–4 min** | Deploy ephemeral Preview URL (`UPSTREAM_MODE=fixtures`) → Playwright on Mobile `375×812` (Chromium + WebKit) & Desktop `1280×800` → core flows + degraded/error states + Light & Dark `axe-core` WCAG AA + LCP/CLS/INP check. | **Blocks merge** on real UX, flow, or a11y regression. Artifacts (traces, screenshots) uploaded on failure. |
| **3. Scheduled Live-API Canary & AI Eval** | Cron `08:15` & `17:15 America/Toronto` (Mon–Fri) + manual dispatch | **2–3 min** | Live staging endpoints calling real Google Maps, TTC, GO, VIVA + live optional Jev/Gemini eval subset; Zod schema validation, p95 latency, grounding & token cost ceiling checks. | **Opens/updates alert (GitHub Issue / notification).** Never blocks unrelated frontend PRs during real transit outages. |
| **4. Release Gate** | Merge to `main` / release tag | **~5 min** | Production deploy → Checkly Hobby synthetic Playwright smoke check against prod URL + **2-minute manual real-phone smoke** (GPS prompt, Light/Dark glance, real GTA lookup) + rollback path verified. | **Blocks public release / triggers instant rollback** (Cloudflare Workers instant version rollback / Vercel instant rollback). |

### 6.2 How the Strategy Scales Without Premature Complexity

| Project Stage | Turn ON Now | Keep OFF / Deferred | Estimated Monthly Tool Spend |
| :--- | :--- | :--- | :--- |
| **Stage 0: Research / Prototype (Now)** | Standalone Playwright + `axe-core` validation script against `ux-prototype.html`; run the 1–2 hr Feature Preview experiment. | Cloud device farms, LangSmith, WireMock, Checkly paid tiers. | **$0** |
| **Stage 1: Solo MVP (TTC + Walk + Drive)** | Gates 1–4 above: GitHub Actions + Playwright (Chromium & WebKit) + MSW fixtures/faults + repo-native golden evals + Cloudflare Workers or Vercel Previews + Checkly Hobby Free + personal phone smoke checks. | BrowserStack Automate, Sauce Labs, LangSmith Plus, Promptfoo, load testing. | **$0 – $5/mo** (Cloudflare Workers Free/Paid or Vercel Hobby) |
| **Stage 2: Multi-Agency Beta (GO + TTC + VIVA + Early Users)** | Add multi-agency live canary routes; add Promptfoo *if* Gemini prompts expand; consider BrowserStack Live (`$39/mo`) *only if* real-user iOS/Android bug reports occur on devices you don't own; enable Percy free tier (`5,000` visual snapshots/mo) if UI grows complex. | Sauce Labs RDC, full enterprise observability suites, multi-region chaos testing. | **$5 – $44/mo** |
| **Stage 3: High Traffic / Multiple Contributors** | Sharded Playwright CI matrix, Checkly Starter (`$24/mo`) multi-location synthetics, k6/Artillery edge load tests for rush-hour spikes, LangSmith/Langfuse *only if* live LLM volume justifies trace analytics. | Keep unit-test bloat off; preserve E2E + contract anchor. | **$30 – $100+/mo** (driven by real traffic) |

### 6.3 Quantitative CI Minute & Cost Model (Solo Developer Capacity Check)

Assuming **Gate 1 ≈ 1.2 min** + **Gate 2 ≈ 3.0 min** = **~4.2 Linux minutes per PR push** and **Gate 3 Canary ≈ 1.5 min × 44 runs/mo ≈ 66 min/mo**:

| Monthly Activity Level | Total Linux CI Mins / Mo | Public Repo GitHub Actions Cost | Private Repo Cost (GitHub Free: `$12/mo` ≈ 2,000 Linux mins) | Cloudflare Workers Builds (Free: 3,000 mins/mo) | Checkly Hobby (Free: 1,000 browser runs/mo) |
| :--- | ---: | ---: | ---: | ---: | ---: |
| **Light Solo (20 PR pushes/mo)** | ~150 min | **$0.00** | **$0.00** (7.5% of free pool) | **$0.00** (~20 min) | **$0.00** (~60 runs) |
| **Active Sprint (60 PR pushes/mo)** | ~318 min | **$0.00** | **$0.00** (15.9% of free pool) | **$0.00** (~60 min) | **$0.00** (~120 runs) |
| **Heavy Iteration (150 PR pushes/mo)** | ~696 min | **$0.00** | **$0.00** (34.8% of free pool) | **$0.00** (~150 min) | **$0.00** (~200 runs) |

*Takeaway:* Even during intense solo sprints (150 PR pushes/month), the complete 4-tier testing & Feature Preview pipeline stays at **`$0.00/month`** on both public and private GitHub Free accounts — zero financial pressure to cut corners on real E2E tests.

### 6.4 Anti-Flake Engineering Playbook (Preventing E2E Suite Rot)

The #1 reason solo developers abandon E2E tests is slow, flaky suites. Enforce seven non-negotiable hygiene rules from Day 1:
1. **Zero live external APIs in Gate 1 & Gate 2:** `fetchMock.disableNetConnect()` in `workerd` tests and `UPSTREAM_MODE=fixtures` in PR previews guarantee deterministic sub-second network responses.
2. **Web-first auto-waiting assertions only:** Use Playwright `expect(locator).toBeVisible()` / `toHaveText()` — **never** arbitrary `page.waitForTimeout()` sleeps (except explicit negative timer-abort proofs like loading cancellation).
3. **Wait for finite CSS transitions before contrast/visual scans:** Always settle `document.getAnimations()` (or run with `reducedMotion: "reduce"` for snapshot checks) before `axe-core` contrast audits so `120 ms` transitions never cause transient contrast flakes.
4. **Normalize scroll offset (`window.scrollTo(0, 0)`) before full-page `axe-core` runs:** Prevents sticky-header scroll overlap from generating spurious WCAG 2.2 `target-size` failures mid-flow.
5. **Retry once with trace capture (`retries: process.env.CI ? 1 : 0`, `trace: "on-first-retry"`):** Instantly separates real deterministic regressions from rare CI runner CPU hiccups while attaching full DOM/network timelines on failure.
6. **Stable semantic + `data-testid` / `data-state` hooks:** Anchor assertions on ARIA roles (`role="alert"`, `role="combobox"`) and explicit `data-testid`/`data-state` contracts — never brittle CSS utility classes.
7. **Hard 4-minute PR E2E ceiling:** If Gate 2 exceeds 4 minutes, split into parallel Playwright shards (`--shard=1/2`, `--shard=2/2`) before adding more specs.

### 6.5 Gate 4: Printable 2-Minute Real-Phone Release Smoke & Rollback Runbook

Before tagging any user-facing release on `main`, open the live Preview/Production URL on your physical iPhone (Safari) and/or Android phone (Chrome) over cellular (not just Wi-Fi) and check off all 8 points:
- [ ] **1. Cold Load & Layout:** Page becomes interactive in `< 2s`, zero horizontal scroll bounce, bottom CTA clears iOS Safari address bar & notch (`100dvh` / `safe-area-inset`).
- [ ] **2. GPS Permission & Denial:** Tap `Use current location` → verify native OS prompt works; test denied/manual fallback types cleanly without iOS input auto-zoom (`font-size >= 16px`).
- [ ] **3. Real GTA Lookup:** Run one real nearby origin → Union Station search; verify Walk, Transit (with live/scheduled badge), and Drive ETAs look physically sane and Google Maps attribution renders.
- [ ] **4. Outdoor Light & Night Dark Glare Check:** Flip Light ↔ Dark toggle; confirm crisp readability, zero contrast washout, and persistence on page refresh.
- [ ] **5. Soft Keyboard Ergonomics:** Tap destination field → confirm autocomplete dropdown remains reachable above virtual keyboard and `Use current location` isn't trapped.
- [ ] **6. Airplane-Mode / Offline Recovery:** Toggle Airplane Mode → tap `Compare options` → confirm calm plain-language error preserves From/To inputs → restore signal → tap `Try again` recovers cleanly.
- [ ] **7. Checkly Production Synthetic Green:** Confirm the live Checkly Hobby Playwright monitor passes against the production domain.
- [ ] **8. Instant Rollback Ready:** If any smoke item fails post-deploy, revert production immediately in `< 10 seconds`:
  ```bash
  npx wrangler rollback   # Cloudflare Workers instant version rollback (zero rebuild)
  ```

---

## 7. Realistic Testing Evidence: Hands-On Playwright Validation of `ux-prototype.html` (Suite v2.0)

> **Historical validation:** This validation executed headless **Chromium** and **WebKit** via **Playwright `1.56.1`** + **`axe-core 4.10.2`** against the temporary `ux-prototype.html` and its companion script, neither of which is shipped. Run `bun run test:e2e` for the current app.
> - **What this proves:** Real multi-engine DOM rendering across **`320px`–`1280px`**, Light & Dark theme parity + persistence (no 3rd theme), WCAG 2.0/2.1/2.2 A/AA compliance across all states (`idle`, `result`, `degraded`, `error`), WCAG 1.4.12 text-spacing & WCAG 1.4.4 200% zoom reflow, `prefers-reduced-motion` collapse, offline zero-external-request hygiene, `>= 44×44 px` mobile touch targets, keyboard focus outline & sticky-header clearance, full simulated user flows & error/degraded recovery, rendered decision determinism invariants, and `4×` CPU + Slow 4G interaction responsiveness.
> - **What this does NOT prove:** Real Cloudflare Worker / Hono backend execution, live Google Maps / TTC / GO / VIVA API connectivity or quotas, real Toronto cellular network handoffs, or physical iOS Safari dynamic `visualViewport` toolbar behavior.

### 7.1 Execution Summary (`node docs/research/verify-ux-prototype.mjs`)

- **Run Result:** **174 / 174 checks passed (0 failures)** in 53 seconds across **2 browser engines** (Chromium + WebKit) and **7 engine × viewport configurations** (`320×568`, `360×740`, `375×812`, `430×932`, `1280×800` Chromium; `375×812`, `1280×800` WebKit) plus dedicated deep accessibility, offline, reduced-motion, determinism, and `4×` CPU + Slow 4G stress passes.
- **Console, Runtime & Network Hygiene:** **0 console errors**, **0 uncaught exceptions**, and **0 external HTTP requests** (`externalHTTP=0`) across all 7 configurations; **Offline Mode (`offline: true`)** passed end-to-end with zero errors.
- **Prototype & Theme Guardrails:** Confirmed visible `Prototype` pill and simulated-data footer disclaimer; confirmed OS `prefers-color-scheme: dark` auto-detection, explicit Light ↔ Dark toggle + `localStorage["wow-theme"]` reload persistence, and **zero** 3rd "eye-protection" theme.
- **Responsive Overflow & Reflow (`320px`–`1280px`):** `scrollWidth === clientWidth` across all 7 viewports and all states (`idle`, `result`, `degraded`, `error`), including **WCAG 1.4.10 Reflow (`320×568`)**, **WCAG 1.4.12 Text-Spacing** (`line-height: 1.5`, `letter-spacing: 0.12em`, `word-spacing: 0.16em` → `375px === 375px`), and **WCAG 1.4.4 200% Font Zoom** on `375×812` (`overflowPx: 0`).
- **Touch Targets (`>= 44×44 px`):** All visible interactive controls on `320×568`, `360×740`, `375×812`, and `430×932` meet or exceed `44×44 px` (accounting for `.clear-btn`'s `::before` `inset: -6px` hit expansion over its `32×32 px` visual icon).
- **Accessibility (`axe-core 4.10.2`, tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`):** **24 separate full-page scans** (Chromium `375×812`, Chromium `1280×800`, and WebKit `375×812` × 4 states × Light & Dark) returned **0 steady-state violations** (24–27 rules passed per scan).
- **Reduced Motion (`prefers-reduced-motion: reduce`):** Confirmed CSS `transitionDuration` collapses to `1e-05s` (`0.01 ms`) and simulated loading completes in `140.6 ms` (matching the shortened `80 ms` reduced-motion timer).
- **Keyboard & Focus Visibility:** First `Tab` reaches `.skip-link`; **10/10** sequential Tab stops show `>= 2px` visible focus outline (`missingOutline=0`) and clear the sticky `.topbar` (`obscured=0`); combobox `ArrowDown` + `Enter` selects `"Union Station, Toronto"`; `Enter` submits and expands `<details>` (`Trip details`).
- **Rendered Decision & Determinism Invariants:**
  - All 6 scenarios verified with consistent leg sums, winner sorted first (`is-recommended`), and **zero** legacy `999999` / `NaN` / `undefined` leaks: `Short TTC wait` (`1+3+4+3=11 min`), `Bunched bus` (`Walk: 15 min`), `GO vs Drive` (`Take GO Transit: 38 min`, Walk flagged `is-impractical`), `VIVA vs Drive` (`Take VIVA Blue: 21 min`), `Degraded TTC feed` (`10 min` scheduled + `Retry live feed` → `Take TTC Line 2: 9 min`), and `Service error` (`role="alert"` + `Try again` → recovered result).
  - **Custom-Trip Determinism:** Identical custom O/D (`Yorkdale Shopping Centre, Toronto` → `Vaughan Metropolitan Centre`) executed twice back-to-back returned byte-identical output (`headline="Walk: 15 min"`, `durations=[15 min, 15 min, 15 min]`).
  - Form validation (`missing destination` + `identical origin/destination`), `Use current location`, `Swap`, and `Cancel` during loading (`data-state="idle"` confirmed after `450 ms`) all verified cleanly.

### 7.2 Measured Performance & Interaction Responsiveness (Observed Local Prototype)

| Engine & Viewport | Initial Load (ms) | FCP (ms) | LCP (ms) | CLS | Theme Toggle Paint (ms) | Loading Skeleton Paint (ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| **Chromium `320×568` reflow-min mobile** | 11.3 | 24.0 | 24.0 | **0.0000** | 24.5 | 34.7 |
| **Chromium `360×740` compact mobile** | 12.4 | 20.0 | 20.0 | **0.0000** | 24.3 | 39.0 |
| **Chromium `375×812` standard mobile** | 11.3 | 12.0 | 12.0 | **0.0000** | 18.5 | 40.7 |
| **Chromium `430×932` large mobile** | 11.5 | 20.0 | 20.0 | **0.0000** | 23.8 | 40.8 |
| **Chromium `1280×800` desktop** | 11.1 | 16.0 | 16.0 | **0.0000** | 8.0 | 43.1 |
| **WebKit `375×812` standard mobile** | 71.8 | 6.0 | *n/a*\* | **0.0000** | 8.0 | 9.0 |
| **WebKit `1280×800` desktop** | 71.7 | 13.0 | *n/a*\* | **0.0000** | 22.0 | 12.0 |
| **Chromium `375×812` (`4×` CPU + Slow 4G)** | — | — | — | — | **9.1** | **11.9** |

*\*Note: Desktop WebKit in Playwright `1.56.1` does not emit `largest-contentful-paint` entries via `PerformanceObserver` (`lcpMs: null`); FCP (`6–13 ms`) and interaction paint latencies (`8–22 ms`) confirm fast rendering. Under combined `4×` CPU + Slow 4G (`1.6 Mbps / 150 ms RTT`) throttling, tap-to-paint latency remained `< 12 ms` — well inside the `< 200 ms` INP budget and `< 100 ms` perceived feedback target.*

### 7.3 Real Nuances Caught During Playwright Validation (Actionable Production Learnings)

Running real multi-engine browser automation immediately surfaced three subtle real-world details that unit tests or static token tables never catch:

1. **Transient Mid-Transition Contrast on Theme Toggle (`120 ms`):** Quantified empirically by our diagnostic hook: scanning `axe-core` at `t = 0 ms` right on `#theme-toggle` click flagged **`14` mid-transition contrast nodes** because `.theme-btn`, `.text-input`, and `.scenario-chip` transition `background-color` over `120 ms` while `color` snaps immediately, dropping to **`0` violations** at steady state (`t >= 160 ms`). In production, transition `color` in sync with `background-color` (or disable color transitions during `[data-mode]` flips) so dark/light toggles never flash a low-contrast frame.
2. **Open Origin Combobox Overlays `Use current location` on Mobile:** Clearing `#origin-input` opens `#origin-listbox` directly over `#locate-btn`, blocking a direct tap on `Use current location` until the listbox is dismissed (`Escape` or outside tap). In the production build, pin *"Use current location"* as the first option inside the origin dropdown (or beside the origin label) to remove that extra mobile tap.
3. **WebKit Mid-Page Scroll Under Sticky Header:** Automated clicks on WebKit `375×812` left `scrollY = 338`, positioning `#destination-clear` (`32×32 px` visual box) partially behind the `61 px` sticky `.topbar` and triggering `axe-core`'s WCAG 2.2 `target-size` partial-obscuration check until scrolled to top. In production E2E suites, verify accessibility both at clean viewport rest (`scrollY = 0`) and across keyboard-scrolled focus (`scroll-padding-top` verified passing `10/10` Tab stops above).

---

## 8. Open Questions & Decisions Needed Before Implementation

Aligned with [`01-requirements-and-audit.md`](./01-requirements-and-audit.md) (`Q1`, `Q5`, `Q7`), [`02-apis-and-data.md`](./02-apis-and-data.md) §5, and [`03-architecture-and-decision-model.md`](./03-architecture-and-decision-model.md):

1. **Hosting Platform Sign-Off (`03` Option A vs. Option B):** Confirm **Cloudflare Workers** (recommended — unlocks `$0–$5/mo` commercial-safe **Worker Previews** + `workerd` integration tests) vs. **Vercel** (`$0` Hobby personal-only / `$20/mo` Pro with native Deployment Protection).
2. **Repository Visibility & CI Minutes (`Q7`):** Walk-or-Wait is currently a public fork on GitHub (free standard GitHub Actions minutes). Confirm whether it stays public or moves private (private Free includes `$12/mo` compute ≈ 2,000 Linux mins/mo — still fits Gates 1 & 2 comfortably).
3. **Preview URL Access Policy:** Confirm whether fixture-backed PR previews (`UPSTREAM_MODE=fixtures`, `X-Robots-Tag: noindex`, zero paid live API calls) are acceptable without login for quick phone testing, vs. gating previews behind Cloudflare Access / Vercel Authentication.
4. **Live Canary & Latency/Freshness SLOs (`Q5`, `Q7`):** Confirm draft SLOs (p50 `< 1.5s`, p95 `< 3.5s`; stale threshold `60–90s`) and the scheduled live-API canary budget (~240 real GTA checks/month — `$0` inside Google's 5,000/mo free tier, with hard GCP quota alert at `$5/mo`).
5. **Real-Device Testing Budget (`Q1`):** Confirm personal iOS Safari + Android Chrome smoke checks on Preview URLs suffice for MVP before paying `$39/mo` for BrowserStack Live at public beta.

---

## 9. Verified 2026 Sources & References

- **Playwright & Accessibility:** Playwright documentation (`playwright.dev`), `@axe-core/playwright` (`playwright.dev/docs/accessibility-testing`), HAR replay (`playwright.dev/docs/mock#mocking-with-har-files`).
- **GitHub Actions Pricing & Security:** GitHub Actions billing & runner rates (2026: free standard runners on public repos; `$12/mo` Free / `$18/mo` Pro included private compute; Linux `$0.006/min`, Windows `$0.010/min`, macOS `$0.062/min`); GitHub Actions `pull_request` vs. `pull_request_target` security guidance and OIDC Environments (`docs.github.com`).
- **Cloud Browser & Synthetic Services (2026):**
  - Checkly pricing (`checklyhq.com/pricing`): Hobby Free (`1,000` browser runs/mo), Starter `$24/mo` annual, Team `$64/mo` annual.
  - Cloudflare Browser Rendering / Browser Run (`developers.cloudflare.com/browser-rendering/`): Workers Free (`10 min/day`, `3` concurrent), Workers Paid (`10 hrs/mo` included, `$0.09/hr` overage, `10` concurrent included, `$2/concurrent` overage).
  - BrowserStack pricing (`browserstack.com/pricing`): Live Desktop `$29/mo`, Live Desktop & Mobile `$39/mo`, Automate Desktop `$99/mo`, Automate Desktop & Mobile `$175/mo`, Percy `5,000` free snapshots/mo.
  - TestMu AI / formerly LambdaTest (`testmuai.com`): entry virtual live `~$15/mo`, automation grids `~$99/mo`.
  - Sauce Labs pricing (`saucelabs.com/pricing`): Live `$39/mo` annual, Virtual Device Cloud `$149/mo` annual, Real Device Cloud `$199/mo` annual.
- **Preview Platforms & Worker Testing (2026):**
  - Cloudflare Workers Previews, Version URLs & Workers Builds (`developers.cloudflare.com/workers/configuration/previews/`, `developers.cloudflare.com/workers/ci-cd/builds/`): Free `3,000` build mins / `1` concurrent, Paid (`$5/mo`) `6,000` build mins / `6` concurrent, `64 MiB` uncompressed bundle cap, `30`-day version retention, `@cloudflare/vitest-plugin` (`workerd`/Miniflare).
  - Vercel Preview Deployments & Deployment Protection (`vercel.com/docs/deployment-protection`, `vercel.com/pricing`): Hobby `$0` (non-commercial), Pro `$20/user/mo`, Vercel Authentication free on Hobby/Pro, Password Protection `$20/mo/project` on Pro, Protection Bypass for Automation (`x-vercel-protection-bypass`).
  - Railway PR Environments (`docs.railway.com`): Hobby `$5/mo` + usage, Pro `$20/mo` + per-second metered usage, automatic PR-close teardown.
  - Fly.io (`fly.io/docs/about/pricing/`): pay-as-you-go per second, no base subscription fee, `flyctl` scripted ephemeral machines.
- **AI Decision & Eval Ecosystem (2026):**
  - TypeSafe Jev (`typesafe.ai`, `@typesafe-ai/sdk`): System One RLCD calibrated decision model (`Choice`, `Score`, `Noul`), 70–500 ms, `$0.042/1M` input tokens (`$0` output; promo `$0.021/1M` through Dec 31, 2026).
  - Google Gemini 2.5 Flash-Lite (`ai.google.dev`): `$0.10/1M` input, `$0.40/1M` output, native JSON Schema structured outputs (`responseMimeType: "application/json"`, `responseSchema`).
  - LangSmith (`langchain.com/pricing`): Developer Free (`1` seat, `5,000` traces/mo, `14`-day retention), Plus `$39/seat/mo` (`10,000` traces/mo).
  - Promptfoo (`promptfoo.dev`): open-source Git-native eval & red-teaming CLI.
