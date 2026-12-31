# Walk-or-Wait — Architecture & Decision Model Research

> **Status:** Planning & Pre-Architecture Research (Verified December 2026)
> **Scope:** Legacy heuristic audit, honest technology evaluations, decision modeling analysis, and recommended foundation architecture for a solo, mobile-first Greater Toronto Area (GTA) travel decision web app.
> **Related Research:** See [`01-requirements-and-audit.md`](./01-requirements-and-audit.md), [`02-apis-and-data.md`](./02-apis-and-data.md), [`04-ux-mobile-first.md`](./04-ux-mobile-first.md), and [`05-testing-and-environments.md`](./05-testing-and-environments.md).

---

## Executive Summary & Verdict Matrix

Walk-or-Wait's core user job is immediate and time-critical: **a GTA commuter wants to know in ~1–2 seconds whether to walk, wait for public transit (TTC, and later GO Transit / VIVA), or drive.** That product reality dictates a simple, explicit, I/O-parallel architecture with transparent deterministic math at its core—not an agentic loop, not a multi-language backend, and not a heavy database-coupled monolith.

| Candidate Technology | Verdict | Core Rationale | Revisit Trigger |
| :--- | :--- | :--- | :--- |
| **Full-Stack TypeScript** | **Adopt** | Single language & shared strict types across UI, edge API, transit adapters, and decision logic; all candidate APIs have native TS/fetch support. | Never (permanent foundation). |
| **Python (for AI/decision service)** | **Reject** | Adds a second runtime, CI pipeline, serialization boundary, and network hop with zero ML-training workload to justify it. | Only if training custom offline transit-delay ML models on GTFS-RT archives. |
| **Cloudflare Workers (+ Hono + Vite React)** | **Adopt (Recommended)** | Free tier permits commercial use (100k req/day, unlimited static assets), ~1–5 ms cold starts at Toronto edge, $5/mo Paid cliff with hard spend caps, built-in Worker Previews for PR test envs, low lock-in via Web Standards. | If a required dependency needs native Node binaries or heavy >10 ms/req CPU on Free tier (move to $5/mo Paid or Option B). |
| **Vercel (+ Fluid Compute)** | **Defer (Option B)** | Excellent DX, native Bun runtime (beta), and effortless Git PR previews, but Hobby prohibits commercial use and jumps to $20/mo Pro with higher scale-from-zero cold starts. | If solo author strongly prefers Next.js App Router or needs full Node/Bun runtime parity. |
| **Bun** | **Adopt (Dev/Test/CI) / Defer (Prod Runtime)** | Fast package installs, script runner, and eval execution locally with zero lock-in; unnecessary as a prod serverless runtime (Workers uses `workerd`; Vercel Bun is beta). | Revisit as prod runtime only if self-hosting a container backend (Option C). |
| **Transparent Deterministic Scoring** | **Adopt (MVP Core + Permanent Fallback)** | <1 ms latency, $0 cost, 100% repeatable, trivial plain-English explanations, property-testable, zero external failure modes. | Permanent core and fallback engine. |
| **Jev by TypeSafe** | **Defer (Optional Phase 2 Hybrid)** | Fast (70–500 ms), calibrated probabilities/confidence, $0.042/1M input tokens ($0 output), no free credits. Overkill for structured numeric ETAs in MVP; genuinely useful in Phase 2 for unstructured transit-alert severity / multi-factor disruption judgment with deterministic fallback. | Once live TTC/GO service alerts + weather advisories exist and golden evals prove measurable gain over rules. |
| **Google Gemini (`@google/genai`)** | **Reject (Hot Path) / Defer (Phase 2 Side Paths)** | User already has credits, but putting an LLM on the synchronous comparison hot path adds 300–1,000+ ms latency and hallucination risk. Best value is cached alert summarization (amortized to ~0 ms), optional NL query parsing, and offline eval fixture generation. | Phase 2 alert summarization (cached per alert ID) or offline golden-dataset generation. |
| **LangSmith** | **Reject (MVP) / Defer** | Premature SaaS overhead for deterministic or single-call AI usage; 5k traces/mo + 14-day retention free tier jumps to $39/seat/mo, plus `waitUntil()` flushing complexity on edge. Structured JSON logs + repo-native eval fixtures are simpler and free. | Only if multi-step prompt chains and online human annotation queues become core. |
| **Agentic Tool-Calling Loops** | **Reject** | The fetch graph (Walk + Transit + Drive) is fixed and parallelizable (`Promise.allSettled`). An agent loop turns 1 parallel hop into 2–5 sequential LLM turns (3–10 s), adds failure modes, and hurts reliability. | Only for an explicit separate asynchronous "multi-stop errand planner" mode, never quick decisions. |

---

## 1. Legacy Codebase & `binomial-probability` Forensic Audit

A direct inspection of the 2019 `controllers/appController.js` and `package.json` confirms that the 2019 prototype's decision logic and backend architecture should be **replaced cleanly rather than refactored in place**.

### 1.1 Exact Flaws in the `binomial-probability` Heuristic

In `controllers/appController.js` (lines 60–92), the legacy app attempts to model rush-hour and bus-arrival uncertainty using `binomial-probability` and `moment`. In practice, it contains multiple compounding defects:

1. **Random Noise Disguised as Statistical Modeling (`L64-L83`):**
   - `rhp` (`L66`) and `s` (`L82`) are drawn via `Math.floor(Math.random() * 9) + 1` on *every request*. Two identical requests one second apart yield different ETAs.
   - `binomialProbability(10, s, 0.5)` returns the point mass $P(X = s)$ for $\text{Binomial}(10, 0.5)$ (ranging from `~0.0098` at $s \in \{1,9\}$ to `~0.246` at $s=5$). Line `L83` computes `Math.round(busData.eta * binomialProbability(10, s, 0.5) + busData.eta) + rushHour`, which arbitrarily inflates bus ETA by a random 1%–25% plus 1–2 minutes—it does not model real headway variance, dwell time, or transit reliability.
   - `Math.random();` on `L64` and `L81` discards its return value (dead statements), and `Math.floor(Math.random()) + 1` on `L69` always evaluates to `1` because `Math.random() < 1`.
   - Rush hour checks `moment().format('ha')` (`L60`, `L68`) in the **server's local timezone** (not `America/Toronto`) and matches only five arbitrary hours (`9am`, `1pm`, `5pm`, `6pm`, `7pm`), omitting `8am` and `4pm`.
2. **Sentinel Corruption Breaks "No Bus" Detection (`L83`, `L90`, `L209-L230`):**
   - `busTime()` uses magic sentinel `999999` to mean "no bus predicted" (`L209`, `L214`, `L222`, `L230`).
   - Line `L83` mutates `busData.eta` *before* line `L90` checks `busData.eta === 999999 || busData.nextBus === 999999`. Because `999999 * (1 + P)` becomes `~1,009,765..1,245,092`, `busData.eta === 999999` is **always `false`**. Whenever a bus exists at the origin stop (`nextBus !== 999999`) but cannot be matched at the destination (`eta === 999999`, e.g., `L209`, `L214`), `noBusCondition` silently fails and feeds a million-minute ETA into the normal decision table.
3. **Incomplete & Illogical Truth Table (`getTravelMode`, `L282-L317`):**
   - Four booleans `(walk < 20, bus.eta >= walk, bunch, noBus)` produce $2^4 = 16$ combinations, but `getTravelMode` enumerates only **15** (`3 wait + 6 cab + 6 walk`). The missing combination (`a && !b && !c && d`) returns an empty string `''`.
   - Rule `bus2` (`!a && b && !c && !d`, `L285`) recommends **`'wait'`** when walking is $\ge 20\text{ min}$ *and* the bus is **slower than or equal to walking** (e.g., recommending waiting for a 55-minute bus over a 25-minute walk).
   - Output includes `'cab'` without ever fetching driving or rideshare ETA, and hardcodes a single 20-minute walk cutoff with zero awareness of driving, transfers, parking, weather, or GTA agencies beyond TTC.
4. **Dead / Syntactically Broken Helper (`coeff`, `L320-L329`):**
   - Unused `function coeff(n, k)` redeclares parameters `const n = 2;` (`L321`) and `const k = 1;` (`L322`) inside its body (a parse-time `SyntaxError` that prevents the module from even loading in Node) and leaks an implicit global `x` on `L327`.

### 1.2 Broader Legacy Backend & Resilience Defects

| Defect Category | Legacy Evidence | Operational Impact |
| :--- | :--- | :--- |
| **Error-Swallowing `try/catch`** | `busTime` (`L123-L125`), `findLatlon` (`L253-L255`), and `walkTime` (`L266-L268`) all `catch (error) { return error }`. | Returns an `Error` instance as normal data, causing secondary `TypeError` crashes on `.data.length`, `.dataValues`, or `.data.rows[0]`. |
| **Broken HTTP Error & Secret Hygiene** | `search` (`L102-L104`) returns `res.json(error)` with HTTP 200; Google key interpolated into Axios URL (`L265`). | Clients receive HTTP 200 `{}` on failures, or serialized Axios error configs that can expose `process.env.API_KEY` from the request URL. `findNearBy` (`L9`) and `findStops` (`L14`) have zero error handling. |
| **Dead & Brittle Upstream Parsing** | Unencrypted `http://restbus.info/...` (`L10`, `L118`, `L120`, `L196`); legacy Google Distance Matrix text parsing via `duration.text.split(" ")` (`L265-L278`). | `restbus.info` is obsolete; parsing English strings instead of numeric seconds (`duration.value`) breaks on `"1 day 2 hours"` or localization. |
| **Data & Index Bugs in `busTime`** | Array index mismatch `busTimes.data[0].values[busTimes.data[1].values.length - 2]` (`L160`); `nextVehicleId` unassigned in `length === 1` branch (`L201`). | Produces out-of-bounds reads/NaN or unconditionally forces `atDestinationTime = 999999`. |
| **Sequential Waterfall & Unnecessary DB** | `search` (`L50-L57`) awaits `busTime`, two MySQL `findLatlon` calls, and `walkTime` sequentially; MySQL + Sequelize + Passport + `session-memory-store` (`package.json#L51-L56`). | Adds avoidable latency, leaks memory in `session-memory-store`, and forces a relational DB + auth stack just to look up static TTC stop coordinates. |
| **Obsolete Runtime & Zero Tests** | `package.json#L4-L11` (`engines`: Node `10.15.0`, npm `6.9.0`; `"test": "echo ... && exit 1"`), `package.json#L38-L49` (`axios ^0.19.0`, `binomial-probability ^1.0.0`, `express ^4.17.1`, `moment ^2.24.0`). | Unsupported runtime, known CVEs, no automated safety net. |

**Architectural Takeaway:** Nothing from `controllers/appController.js` or the legacy dependency graph should be carried forward. The new foundation must guarantee **deterministic baseline math, explicit typed error handling, parallel upstream fetching, stateless core lookup (no mandatory DB/auth for MVP), and complete separation of upstream adapters from decision logic.**

---

## 2. Candidate Technology & Decision Model Evaluations

Every candidate below is evaluated strictly against Walk-or-Wait's actual needs as a solo-maintained, free/low-cost, mobile-first GTA commute tool.

### 2.1 Language Stack: Full-Stack TypeScript vs. TypeScript + Python

* **Problem:** Should Walk-or-Wait standardize on TypeScript end-to-end (frontend, backend API, transit adapters, decision engine), or add a Python backend service for AI/decision components?
* **Options:**
  1. **Full-Stack TypeScript (`strict: true`):** Single language and monorepo/single-package workspace; shared Zod/Valibot runtime schemas and domain types (`TripQuery`, `ModeOption`, `DecisionResult`, `FreshnessStatus`) across UI, backend, and tests.
  2. **Polyglot TypeScript + Python (FastAPI):** TypeScript frontend/BFF + separate Python service hosting decision scoring, Jev, or Gemini calls.
* **Trade-offs:**
  - *Ecosystem Reality (Verified 2026):* Every external service Walk-or-Wait may call has first-class TypeScript/Web-Standards support: Google Gemini's official unified SDK (`@google/genai`), TypeSafe's official SDK (`@typesafe-ai/sdk` or direct `fetch` to `POST /v1/systemone`), Google Maps Routes API (REST JSON), GO Transit Open Data (REST JSON / GTFS-RT), and TTC/YRT feeds (XML/JSON/GTFS-RT protobuf via `gtfs-realtime-bindings` / `pbf`).
  - *Operational Cost of Python:* Adds a second dependency manager (`uv`/`pyproject.toml`), second CI test/lint matrix, duplicated domain contracts, cross-service HTTP/auth wiring, extra deployment target (Cloudflare Workers Python is still constrained compared to native JS/TS), and an extra network hop on a latency-sensitive mobile request.
  - *Where Python Would Win:* Custom offline machine learning training (PyTorch, scikit-learn, pandas over gigabytes of historical GTFS-RT delay archives). Walk-or-Wait has **no custom model training requirement**.
* **Verdict:** **Adopt** full-stack TypeScript; **Reject** Python for MVP and near-term phases. Revisit only if custom offline ML training on historical GTA transit telemetry becomes a confirmed product goal.

---

### 2.2 Hosting & Tooling: Cloudflare Workers vs. Vercel (and Bun)

* **Problem:** Select a hosting platform and developer toolchain that delivers fast mobile responses in the GTA, free/low-cost predictable scaling, low lock-in, and reliable PR preview environments (aligned with Feature-Based Test Environments in [`05-testing-and-environments.md`](./05-testing-and-environments.md)).
* **Options:**
  1. **Cloudflare Workers** (Static Assets + Hono API + `@cloudflare/vite-plugin` on `workerd`).
  2. **Vercel** (Fluid Compute Functions + Next.js App Router or Vite/Hono, Node.js or Bun runtime).
  3. **Bun** (evaluated separately as a *dev/test/package tool* vs. *production serverless runtime*).
* **Verified 2026 Platform Comparison:**

| Dimension | Cloudflare Workers | Vercel (Fluid Compute) |
| :--- | :--- | :--- |
| **Free Tier & Commercial Use** | **$0/mo** — **Commercial use permitted** within limits. 100,000 Worker requests/day; **unlimited free static asset requests** (up to 20,000 files, 25 MiB/file); 3,000 Workers Builds min/mo. | **$0/mo Hobby** — **Strictly personal/non-commercial use only.** Hard monthly caps (project pauses if exceeded): 1M invocations, 4 hrs Active CPU, 360 GB-hrs provisioned RAM, 100 GB Fast Data Transfer, 1M CDN requests, 100 deploys/day. |
| **Compute & I/O Limits (Free)** | **10 ms CPU time / invocation** (network I/O wait on Maps/TTC/GO/Jev does *not* count toward CPU); 128 MB RAM; 50 subrequests/invocation. | **4 hrs Active CPU / month** (I/O wait excluded under Fluid Compute); 300 s max duration; 1 vCPU / 2 GB standard instance. |
| **First Paid Tier & Bill Safety** | **$5/mo Workers Paid**: 10M req/mo (+$0.30/M), 30M CPU ms/mo (+$0.02/M), 30 s default / 5 min max CPU per req, 10,000 subrequests/req, **configurable hard spending caps**. | **$20/mo Pro per seat** ($20 included usage credits, metered overages on bandwidth/compute/ISR). 4× Cloudflare's base cost. |
| **Cold Starts & GTA Latency** | **~1–5 ms** (V8 isolates) running directly at Cloudflare's Toronto edge PoP. Effectively zero scale-from-zero penalty for sporadic commuter traffic. | **~100–500+ ms** on true scale-from-zero cold starts (Fluid Compute claims ~99.37% warm hit rate via concurrency sharing on active apps, but low-traffic solo apps scale to zero more often). |
| **Node.js & Bun Runtime Support** | Runs V8 `workerd` (not Node or Bun). However, as of compat date **2026-08-04**, `nodejs_compat` / `nodejs_compat_v2` is **enabled by default** (covers `crypto`, `buffer`, `util`, etc.). No native C++ addons or local disk FS. | Full Node.js runtime **plus native Bun runtime (public beta)** via `"bunVersion": "1.x"` in `vercel.json` (`Bun.serve()` supported, up to 5 GB uncompressed bundle). |
| **Preview Deployments** | **Worker Previews** (`wrangler preview` + Workers Builds): stable `<preview>-<worker>.<subd>.workers.dev` URLs per PR, automatic `X-Robots-Tag: noindex`, isolated `[previews.vars]` + preview secrets, scriptable cleanup (`wrangler preview delete`) on PR close. | Best-in-class zero-config Git PR preview URLs (`*.vercel.app`) out of the box; optional Deployment Protection (auth/password/SSO depending on tier). |
| **Built-in Edge Cache / KV** | **Cache API** (512 MB max object, shares 50 subrequest Free limit) + **Workers KV Free** (100k reads/day, 1k writes/day, 1 GB). | Requires external cache/store (e.g., Upstash Redis / Vercel Marketplace) for cross-invocation caching. |
| **Vendor Lock-In** | **Low** when using Web Standards (`fetch`, `Request`/`Response`) + Hono + Vite SPA; **Moderate** only if tightly coupled to KV/D1 bindings without a thin adapter interface. | **Low** with standard Vite/Hono; **Medium–High** if tightly coupled to Next.js App Router, Server Actions, and Vercel-specific middleware/ISR semantics. |

* **Trade-offs & Caveats:**
  - *Cloudflare's 10 ms Free CPU Watch-Item (Aligned with `02-apis-and-data.md` live probes):* JSON parsing and deterministic scoring take `<1–3 ms` CPU (well inside 10 ms), and waiting on upstream HTTP APIs uses 0 ms CPU. **However**, because TTC's legacy NextBus stop-scoped XML API is retired (`umoiq.com` unsupported) and the active official TTC surface feeds (`bustime.ttc.ca/gtfsrt/{trips,vehicles}` / `gtfsrt.ttc.ca`) serve **~400–594 KB regional GTFS-RT Protocol Buffers**, decoding full TTC surface GTFS-RT feeds inside a synchronous user request can exceed the **10 ms Free CPU cap**. **Two clean mitigations:**
    1. *Phase 1 ($0/mo):* Use Google Routes (`WALK` + `TRANSIT` Essentials, 10k free/mo; `DRIVE` Pro, 5k free/mo) + lightweight `gtfsrt.ttc.ca/alerts/all` (~22 KB) for MVP comparisons, keeping hot-path Worker CPU well under 10 ms.
    2. *Phase 2 ($5/mo Workers Paid or Cron Ingestion):* Add stop-scoped **GO Transit `Stop/NextService`** JSON (45–60s server cache) and decode ~594 KB TTC/YRT GTFS-RT feeds via a scheduled Cron Trigger Worker (writing stop-indexed JSON snapshots to KV) or under Workers Paid (30 s default CPU limit), keeping user-facing `/api/compare` CPU at `<2 ms`.
  - *Bun Evaluation:*
    - **As local dev/CI tooling (`bun install`, `bun test`, running eval scripts):** Very fast TypeScript execution with standard `package.json` compatibility and near-zero switching cost (can fall back to `pnpm` + Node 22 LTS + `vitest` anytime). Note that Playwright tests run on Node in CI, so keeping code standard Web/ES2022 TypeScript without `Bun.*`-proprietary APIs keeps tooling completely portable.
    - **As production serverless runtime:** Unsupported on Cloudflare Workers (`workerd`) and public beta on Vercel. Because Walk-or-Wait is overwhelmingly I/O-bound (waiting on external transit/maps APIs), Bun's production runtime throughput offers negligible user-facing benefit over `workerd` or Node.js.
* **Verdicts:**
  - **Cloudflare Workers (+ Hono + Vite React):** **Adopt (Primary Recommendation)** — strongest match for free-tier sustainability (commercial-safe), sub-5 ms Toronto edge cold starts, built-in edge caching/KV, predictable $5/mo upgrade with spend caps, Worker Previews for PR test environments, and Web-Standards portability.
  - **Vercel:** **Defer (Strong Option B Alternative)** — pick only if the author specifically prefers Next.js App Router or hits a hard Node/Bun native-library requirement, accepting the Hobby non-commercial restriction and $20/mo Pro jump.
  - **Bun:** **Adopt optionally for local dev/package management/TS script execution** (strictly avoiding `Bun.*` runtime APIs in app source); **Defer** as a production serverless runtime.

---

### 2.3 Decision Modeling: Deterministic Scoring vs. Jev by TypeSafe vs. Hybrid

* **Problem:** Walk-or-Wait must turn raw multi-modal trip data—walking time, transit wait + ride + transfer risk + bus bunching, driving time + parking uncertainty, and eventually weather/service alerts—into a clear, trustworthy recommendation (`Walk` / `Transit` / `Drive`) that commuters can verify at a glance.
* **Verified 2026 Facts on Jev by TypeSafe (`docs.typesafe.ai` / `typesafe.ai`):**
  - **What Jev Is:** TypeSafe AI's **"System One" decision model**—explicitly *not* an autoregressive text-generating LLM. You send a `state` (text, JSON, or image) plus typed `questions` to `POST https://api.typesafe.ai/v1/systemone` (or `@typesafe-ai/sdk`, which is `fetch`-based and edge-compatible, or via Cloudflare Workers AI binding `typesafe/jev`).
  - **Primitives:** Evaluates multiple questions in one parallel pass: `Choice` (pick from up to 255 options), `Score` (ordered rubric up to 10 levels), `Noul` (binary probability `0..1`), and `Box` (image coordinates).
  - **Calibrated Confidence, No Prose:** Trained via RLCD (Reinforcement Learning for Calibrated Decisions), Jev returns full probability distributions plus a calibrated `confidence` score (`0..1`) derived from probability separation—allowing software to fall back cleanly when confidence is low. Crucially, **Jev does NOT generate natural-language prose explanations.**
  - **Latency:** Documented **70–500 ms** end-to-end (developer median ~90–300 ms).
  - **Pricing & Billing Nuance (Direct API vs. Cloudflare Workers AI):**
    - Standard rate is **$0.042 per 1M input tokens** and **$0 for output tokens** (a 50% intro promo `$0.021/1M` on `jev-1.16` ends Dec 31, 2026; US-only regional endpoint `api.us.typesafe.ai` adds a 1.1× multiplier). Practically, 10,000 trip calls at ~500 input tokens each = 5M tokens ≈ **$0.21**.
    - **Direct TypeSafe API (`api.typesafe.ai`):** Offers **no free tier or free signup credits**—testing requires funding a paid balance upfront.
    - **Cloudflare Workers AI (`typesafe/jev`):** Although Cloudflare Workers AI provides **10,000 free Neurons/day** for *native* `@cf/*` models, **`typesafe/jev` is a third-party catalog model (no `@cf/` prefix) and does NOT draw from the 10,000 free Neurons/day quota**—invoking `typesafe/jev` via Cloudflare requires **prepaid AI Gateway Unified Billing credits or Bring-Your-Own-Key (BYOK)**. Either route therefore requires funding credits upfront (unlike the user's already-funded Google Gemini credits).

* **Honest Head-to-Head Comparison:**

| Dimension | Legacy Binomial Heuristic (2019) | Transparent Deterministic Scoring (MVP) | Hybrid: Deterministic + Jev (Phase 2) |
| :--- | :--- | :--- | :--- |
| **Core Mechanism** | Random binomial PMF jitter + 15/16 boolean table | Explicit generalized-time formula (`effectiveMin`) + invariant rules | Deterministic ETA math + Jev evaluates unstructured alerts/risk -> gated by confidence & timeout |
| **Added Latency** | <1 ms | **<1 ms** | **+90–300 ms** median (capped at **400 ms** hard timeout) |
| **Cost (10k trips)** | $0 | **$0** | **~$0.21** (requires prepaid TypeSafe API or CF AI Gateway credits; neither direct API nor `typesafe/jev` is covered by CF's 10k free Neurons/day) |
| **Determinism & Testability** | Non-deterministic (`Math.random()`) | **100% deterministic**, trivial golden & property tests | Probabilistic (`confidence`-calibrated), requires eval suite + fallback tests |
| **Explainability** | Opaque / nonsensical | **100% transparent** (exact minute penalties map 1:1 to plain-English reason chips) | **Moderate** (probabilities + rubric scores show *what* scored high, not exact weights; UI still needs deterministic templates) |
| **Unstructured Signals** (TTC/GO alert text, weather warnings) | None | Brittle if hand-coded with regex/keyword lists | **Strong** — Jev `Score`/`Noul` excels at scoring messy alert prose without fragile regexes |
| **Failure Modes** | Corrupts `999999` sentinel, crashes on missing data | Zero external network failure modes | External API outage/timeout/low confidence -> **must fall back cleanly to deterministic engine** |

* **Honest Engineering Judgment:**
  1. **Never use a neural model for arithmetic or clean structured comparisons.** Adding `6 min wait + 11 min ride + 4 min stop walk = 21 min` or noticing that a 12-minute walk beats a 21-minute bus is deterministic math. Calling Jev on clean numeric inputs in MVP v1 adds 90–300 ms latency, an external paid dependency, and *worse* explainability than a 40-line pure TypeScript scorer.
  2. **Deterministic Generalized-Time Scoring covers ~90% of real commute decisions cleanly:**
     Every available mode is converted into an explicit, inspectable `effectiveMinutes` score alongside raw `doorToDoorMinutes`:
     ```ts
     // Explicit, human-readable generalized-time scoring (MVP core + permanent fallback)
     // Raw ETA is always shown prominently; penalties explain reliability/effort trade-offs.
     interface ScoreBreakdown {
       rawMinutes: number;
       penalties: Array<{ reason: string; minutes: number }>;
       effectiveMinutes: number;
     }

     // Example explicit penalties (tunable constants, zero hidden magic):
     // - Walk: +0 min (<= 15 min), +3 min gentle fatigue buffer (> 25 min), +weatherWalkPenalty (Phase 2)
     // - Transit: waitMinutes + rideMinutes + walkToFromStops
     //            + bunchingPenalty (+6 min if >= 2 vehicles bunched / gap > 2x headway)
     //            + transferPenalty (+5 min per transfer)
     //            + staleFeedPenalty (+4 min if live feed > 90s old or scheduled-only)
     // - Drive: trafficMinutes + parkingSearchBuffer (+5 min downtown / user-configurable)
     ```
     - **Close-Call Handling:** If the top two modes are within `<= 3 effectiveMinutes`, present it honestly as a **close call** (e.g., *"Walk (14 min) edges out Bus 504 (15 min) — no wait uncertainty"*), rather than pretending fake precision.
     - **Hard Invariants (Verified in CI):** Never recommend a slower, less reliable mode without an explicit stated factor; never treat unavailable/stale transit as `999999` minutes; always preserve full comparison cards so the user has final agency.
  3. **Where Jev Genuinely Earns Its Keep (Phase 2 Hybrid):**
     Once Walk-or-Wait integrates **unstructured live text**—such as TTC/GO service alerts (*"Line 1: No subway service between St George and St Andrew due to a track issue; shuttle buses running with heavy crowding"*) or Environment Canada weather advisories—hand-coded keyword regexes become fragile. Jev's `Score` (`disruptionSeverity: 1..5`, `walkDiscomfort: 1..5`) and `Noul` (`affectsRoute`, `shuttleBusChaos`) primitives map messy text into calibrated structured inputs that feed directly into the deterministic scorer's penalty table—**keeping code in full control of the final decision**, with a **400 ms hard timeout** and **`confidence >= 0.70` gate** falling back seamlessly to deterministic rules.

* **Verdict:** **Adopt** Transparent Deterministic Scoring as the MVP engine and permanent fallback; **Defer** Jev by TypeSafe to an optional **Phase 2 Hybrid** experiment, gated on proving measurable lift over deterministic rules on a golden commute-scenario eval suite (and noting that cached Gemini alert normalization using existing user credits should be benchmarked against Jev before adding a separate TypeSafe billing account).

---

### 2.4 Google Gemini (Existing User Credits)

* **Problem:** The solo owner already holds Google Gemini credits. Where—if anywhere—does Gemini add real user value without introducing latency, nondeterminism, or hallucinated ETAs?
* **Verified 2026 Facts (`ai.google.dev`):**
  - Official unified TypeScript SDK is **`@google/genai`** (replaces deprecated `@google/generative-ai`), using standard `fetch` (edge-compatible).
  - Supports strict **Structured Outputs** (`responseMimeType: "application/json"` + `responseSchema`).
  - Official paid-tier pricing (per 1M tokens):
    - **Gemini 3.1 Flash-Lite:** `$0.25` input / `$1.50` output (ultra-low latency tier).
    - **Gemini 3.5 Flash-Lite:** `$0.30` input / `$2.50` output.
    - **Gemini 3.x Flash (e.g., 3.6/3.8 Flash):** `$1.50` input / `$7.50` output standard starting Jan 1, 2027 (`$0.75` / `$3.75` intro through Dec 31, 2026).
    - Batch API provides 50% off for offline jobs.
  - **Privacy Caveat:** The Google AI Studio *Free Tier* may log prompts/responses for model improvement; **paid API keys / Vertex AI credits do NOT train on user data**. Always use the paid credit key (never free-tier logging) if sending any user trip context.
* **Options & Trade-offs:**
  1. *Synchronous Recommendation / Explanation Writer (Hot Path):* Call Gemini on every `/api/compare` request to pick the winner or write the summary sentence.
     - **Fatal flaws:** Adds **300–1,000+ ms** to every request, risks subtle numeric hallucinations (saying "12 min" when the card says "14 min"), breaks repeatability, and wastes tokens restating structured facts that a 10-line deterministic template renders in `<0.1 ms` with 100% factual accuracy.
  2. *Cached Service-Alert Normalizer (Phase 2 Async / Edge-Cached):* When TTC/GO publishes a new text alert, call `gemini-3.1-flash-lite` **once per unique `alertHash`** with strict `responseSchema` to extract `{ severity: 1..5, summaryOneLine, affectsSubwayOrBus }` and cache the result in Workers KV for 15–60 minutes.
     - **Value:** Amortizes both latency (~0 ms on cache hit) and cost (pennies/month covered by existing credits), eliminates the need for a separate TypeSafe account if Jev isn't used, and handles messy GTA transit prose cleanly.
  3. *Optional User-Initiated Natural Language Query Parser (Phase 2+):* If a user taps a secondary "Ask" / free-text box (*"Union to Eaton Centre, carrying heavy bags, raining"*), Gemini Flash-Lite parses structured trip constraints (`origin`, `destination`, `avoidWalking: true`) once; core form input stays 100% deterministic.
  4. *Offline Engineering & Eval Harness (Phase 1+):* Use existing Gemini credits offline in dev/CI to generate realistic GTA commute edge-case scenarios or audit copy clarity—zero production latency or outage surface.
* **Verdict:** **Reject** Gemini on the synchronous recommendation hot path; **Defer (Adopt Selectively in Phase 2)** for **cached per-alert normalization**, optional NL query parsing, and offline eval-dataset generation.

---

### 2.5 LangSmith

* **Problem:** Does Walk-or-Wait need LangSmith for tracing and evaluations?
* **Verified 2026 Facts (`langchain.com/pricing`):**
  - **Developer (Free):** $0/mo, 1 seat, **5,000 base traces/month**, **14-day retention**, 1 workspace (no separate dev/preview/prod workspace isolation).
  - **Plus (Paid):** **$39/seat/month** (10,000 base traces, ~$0.50 per 1k extra base traces, extended retention billed extra, 3 workspaces).
  - **Edge Runtime Friction:** Using `langsmith` on Cloudflare Workers requires wrapping flush calls in `ctx.waitUntil()` so telemetry doesn't block user responses or get dropped when the isolate terminates.
* **Options & Trade-offs:**
  1. **LangSmith SaaS:** Gives visual trace trees, prompt playground, and online eval dashboards—valuable for multi-agent or heavy prompt-engineering apps. For a deterministic MVP (0 LLM calls) or a Phase 2 app with 1 cached Flash-Lite alert parser, LangSmith adds SDK weight, a 14-day retention cap, a 1-workspace limit on free tier, and a steep **$39/mo** upgrade cliff.
  2. **Structured JSON Logs + Repo-Native Golden Eval Suite (Recommended):**
     - Emit one compact structured JSON log per `/api/compare` request (`requestId`, `engineVersion`, `modeDurationsMs`, `upstreamStatuses`, `freshness`, `recommendedMode`, `fallbackUsed`, `totalLatencyMs`) to Cloudflare Workers Logs (free observability tier) or standard stdout.
     - Store version-controlled golden commute scenarios in `tests/evals/commute-scenarios.json` and run deterministic assertions + schema/invariant checks directly in CI (`bun test` / `vitest`). Zero cost, infinite git history, works offline, aligns directly with [`05-testing-and-environments.md`](./05-testing-and-environments.md).
* **Verdict:** **Reject** for MVP; **Defer** indefinitely unless Walk-or-Wait introduces multi-step LLM prompt chains requiring visual trace debugging and online human annotation.

---

### 2.6 Agentic Features

* **Problem:** Should Walk-or-Wait use an LLM agent (autonomous tool-calling loop that decides which transit/map APIs to call, inspects responses, and synthesizes a recommendation)?
* **Honest Evaluation:**
  - **Why an Agent Loses Here:** Every "Walk, Wait, or Drive?" query requires the exact same deterministic data set: origin/destination resolution, walking route, driving route, and live transit arrivals for nearby GTA agencies. Running those in a fixed **`Promise.allSettled()` parallel fan-out** takes `max(upstreamLatencies)` (~400–900 ms) and costs zero reasoning tokens.
  - **What an Agent Adds:** An autonomous tool-calling loop serializes decisions across **2–5 sequential LLM round-trips (3–10 seconds)**, introduces non-deterministic tool omissions (e.g., forgetting to check driving or misformatting stop IDs), complicates partial-failure recovery, adds prompt-injection surface on untrusted transit alert strings, and turns a $0/request deterministic flow into a metered LLM loop.
  - **Narrow Future Boundary (If Ever Considered):** The *only* user job where an agentic loop could legitimately outperform a fixed pipeline is an **asynchronous, open-ended multi-constraint trip planner** (e.g., *"I need to stop by a pharmacy and pick up groceries between Union and Vaughan before 6pm while avoiding rain"*). That is a distinct, opt-in secondary product mode—not Walk-or-Wait's instant commute checker—and would carry heavy complexity costs: strict tool allowlists, max-step/token budget caps, sandboxed prompt-injection guards, streaming UX, and dedicated eval infrastructure.
* **Verdict:** **Reject** for Walk-or-Wait. Fixed parallel orchestration + deterministic decision engine (with optional non-agentic Phase 2 Jev or cached-Gemini enrichment) is strictly faster, cheaper, simpler, and more resilient.

---

## 3. Recommended Foundation Architecture

### 3.1 Narrowed Architecture Options (3 Viable Stacks, 1 Clear Recommendation)

| Stack Option | Summary | Pros | Cons / Risks | Monthly Cost (MVP → Growth) |
| :--- | :--- | :--- | :--- | :--- |
| **Option A (Recommended): Cloudflare Workers + Hono + Vite (React + TS)** | Single TypeScript repo deployed as one Worker with Cloudflare Static Assets (`@cloudflare/vite-plugin`). Hono serves `/api/*`; React SPA serves UI. | **Commercial-friendly free tier**; ~1–5 ms Toronto edge cold starts; built-in Cache API + KV; native **Worker Previews** for PR E2E testing; low lock-in (pure Web Standards + Hono runs anywhere); hard spend caps on Paid. | 10 ms CPU/req limit on Free (requires keeping heavy GTFS-RT protobuf parsing off hot path or upgrading to $5/mo); `workerd` isn't full Node (no native C++ addons). | **$0/mo** → **$5/mo** (Workers Paid) |
| **Option B (Strong Alternative): Vercel + Next.js App Router (or Vite/Hono) + TS** | Full-stack TS on Vercel Fluid Compute with Git PR previews; Node.js or Bun (beta) runtime. | Fastest zero-config Git preview DX; full Node.js / Bun compatibility (zero edge-runtime friction); strong Next.js ecosystem if SSR/SEO ever mattered. | **Hobby forbids commercial use** (forces **$20/mo Pro** jump); higher scale-from-zero cold starts (~100–500 ms); Next.js App Router adds abstraction/magic overhead unnecessary for a 1-screen mobile tool; external Redis/KV needed for caching. | **$0/mo** (personal only) → **$20/mo** (Pro) |
| **Option C (Defer): Fly.io / Railway + Hono + Bun/Node + Vite React** | Containerized long-running TS server + CDN static frontend. | Zero edge-runtime limits; supports persistent in-memory GTFS-RT polling loops and WebSockets natively. | Higher solo ops burden (Dockerfiles, health checks, auto-sleep wake latency or always-on compute billing, custom PR preview scripting). | **~$5–$10/mo** baseline |

**Clear Recommendation: Option A — Cloudflare Workers + Hono + Vite (React + TypeScript).**
Walk-or-Wait is an interactive, single-flow mobile utility—it does **not** need complex SSR, React Server Components, or a relational database for MVP. A clean Vite React SPA paired with a thin Hono TypeScript API on Cloudflare Workers eliminates framework magic, keeps code explicit and readable, runs right at the Toronto edge with zero cold-start jank, gives built-in PR Worker Previews (directly enabling the feature-based test environments in [`05-testing-and-environments.md`](./05-testing-and-environments.md)), and stays $0/month without non-commercial license traps.

---

### 3.2 System Architecture & Request Data Flow

```mermaid
flowchart LR
  User["Mobile Browser SPA (React + TS)"]
  EdgeStatic["Cloudflare Edge Static Assets (Free, Cached)"]
  WorkerAPI["Cloudflare Worker / Hono API (/api/compare)"]
  Cache["Edge Cache / Workers KV (Open Transit + Alert Cache)"]

  subgraph Parallel["Parallel Fan-Out (Promise.allSettled + AbortSignal.timeout)"]
    WalkDrive["Google Maps Routes API (Walk + Drive + Transit Essentials)"]
    TTC["TTC Alerts (gtfsrt.ttc.ca/alerts/all ~22KB MVP) + Surface GTFS-RT (Phase 2 Cron)"]
    GO["GO Transit Stop/NextService & YRT/VIVA Adapters (Phase 2)"]
  end

  subgraph Decision["Pure TypeScript Decision Core"]
    Norm["Normalize ModeOptions + Freshness"]
    Scorer["Deterministic Generalized-Time Scorer (MVP + Permanent Fallback)"]
    OptionalAI["Optional Phase 2: Jev / Cached Gemini Alert Severity (400ms cap)"]
    Explain["Plain-English Reason & Confidence Formatter"]
  end

  User -->|Initial load| EdgeStatic
  User -->|POST /api/compare| WorkerAPI
  WorkerAPI <-->|15-30s open-feed cache| Cache
  WorkerAPI --> WalkDrive
  WorkerAPI --> TTC
  WorkerAPI -.-> GO
  WalkDrive --> Norm
  TTC --> Norm
  GO -.-> Norm
  Norm --> Scorer
  Norm -.-> OptionalAI
  OptionalAI -.->|"Confidence >= 0.70"| Scorer
  Scorer --> Explain
  Explain -->|"Typed JSON + Freshness + Degraded Flags"| User
```

#### Parallel Orchestration Sequence (Single-Hop Latency Budget)

```mermaid
sequenceDiagram
  participant UI as Mobile Web App
  participant API as Hono Worker (/api/compare)
  participant Cache as Edge Cache / KV
  participant Maps as Google Routes API
  participant Transit as TTC / GO Adapter
  participant Core as Deterministic Scorer

  UI->>API: POST /api/compare (origin, destination, prefs)
  API->>API: Validate schema + Check per-IP rate limit
  par Parallel Upstream Fan-Out (Promise.allSettled)
    API->>Maps: Walk + Drive routes (timeout 3000ms)
    Maps-->>API: Walk & Drive ETAs (or typed failure)
  and
    API->>Cache: Check stop/corridor key (TTL 15-30s)
    alt Cache Hit
      Cache-->>API: Fresh live arrivals
    else Cache Miss
      API->>Transit: Fetch live arrivals (timeout 2500ms)
      Transit-->>API: Arrivals + vehicle/bunching signals
      API--)Cache: Store open-feed snapshot (waitUntil)
    end
  end
  API->>Core: Score available modes + attach freshness/reasons (<1ms)
  Core-->>API: DecisionResult (recommendedMode, options[], warnings[])
  API-->>UI: HTTP 200 JSON (or 400/429/503 explicit error)
```

**Target Latency Budget:**
- Edge routing + Worker startup + validation: `<15 ms`
- Parallel upstream ceiling (`max(Routes, Transit)`): `300–1,000 ms` typical (`2.5–3.0 s` hard timeout per provider)
- Deterministic scoring + formatting: `<2 ms`
- **Typical mobile end-to-end response:** **~0.5–1.2 seconds** (with partial fallback never exceeding ~3.1 seconds even if one provider hangs).

---

### 3.3 Simple, Readable Module Layout (Anti-Over-Engineering)

To enforce simple, explicit, human-readable code without unnecessary abstractions:

```text
src/
├── shared/
│   └── contracts.ts          # Zod/Valibot schemas & TS types shared by UI + API
├── decision/
│   ├── score-modes.ts        # Pure deterministic generalized-time scorer (<1ms, zero I/O)
│   ├── detect-bunching.ts    # Pure headway/bunching detector
│   ├── format-reasons.ts     # Deterministic plain-English reason templates
│   └── optional-jev.ts       # (Phase 2 only) Thin Jev/alert adapter behind timeout + fallback
├── server/
│   ├── index.ts              # Hono app entrypoint (routes, rate limit, structured JSON logs)
│   ├── result.ts             # Explicit Result<T, ApiError> union (zero error swallowing)
│   └── providers/
│       ├── types.ts          # Minimal TransitProvider & RoutingProvider interfaces
│       ├── google-routes.ts  # Server-side Routes API client (AbortSignal.timeout)
│       ├── ttc.ts            # TTC live arrivals adapter + open-feed edge caching
│       └── go-transit.ts     # (Phase 2) Metrolinx GO Open Data adapter
└── client/
    ├── App.tsx               # Clean single-flow mobile-first UI (Light + Dark themes)
    ├── components/           # Location input, Mode cards, Degraded/Freshness banner
    └── api.ts                # Typed fetch wrapper for /api/compare
```

**Code-Quality Guardrails:**
- **Zero error-swallowing `catch` blocks:** Every provider adapter returns a discriminated union `ProviderResult<T> = { ok: true; data: T; fetchedAt: string; freshness: 'live' | 'scheduled' | 'estimated' } | { ok: false; code: 'TIMEOUT' | 'RATE_LIMITED' | 'UPSTREAM_ERROR' | 'NO_SERVICE'; retryable: boolean }`.
- **Flat, readable control flow:** Avoid deeply nested loops or clever bitwise/boolean truth tables; every scoring penalty is a named helper function with an explicit unit (`minutes`) and reason string.
- **Zero runtime DB required in MVP:** Stop lookup and autocomplete rely on provider APIs or small bundled/edge-cached static stop indices—eliminating MySQL, Sequelize, Passport, and session-store maintenance completely.

---

### 3.4 Error Handling, Degraded-Mode & Resilience Matrix

Aligned directly with the API failure modes in [`02-apis-and-data.md`](./02-apis-and-data.md) and UX states in [`04-ux-mobile-first.md`](./04-ux-mobile-first.md):

| Failure / Degraded Scenario | Detection Mechanism | Backend Behavior | User-Facing Outcome (Plain Language) |
| :--- | :--- | :--- | :--- |
| **TTC / GO Transit feed timeout (>2.5 s) or HTTP 5xx** | `AbortSignal.timeout(2500)` + `Promise.allSettled` | Mark `transit` as `{ status: 'unavailable', reason: 'FEED_TIMEOUT' }`. Still return Walk & Drive. | Shows Walk vs. Drive immediately + calm banner: *"Live TTC arrivals aren't responding right now — showing Walk & Drive."* |
| **Transit feed returns stale data (>90–120 s old), flaps to 0 entities (e.g., `gtfsrt.ttc.ca/trips/subway`), or scheduled-only** | Compare upstream timestamp vs. `Date.now()`; reject 0-entity snapshots when a prior good snapshot is within TTL | **Never overwrite last-good cache with 0-entity snapshot**; once TTL expires, tag `freshness: 'stale'` or `'scheduled'` + attach `alerts/subway` and add explicit uncertainty penalty in scorer. | Displays *"Scheduled estimate (live feed unavailable)"* badge on transit card; avoids false "no trains" alerts or over-confident picks. |
| **No transit vehicle predicted / outside service hours** | Explicit `NO_SERVICE` state (never magic `999999`!) | Exclude transit from winning recommendation; keep Walk & Drive ranked cleanly. | Transit card states *"No upcoming service found"* with Walk/Drive clearly compared. |
| **Google Routes API rate-limited (429) or down (5xx)** | HTTP status check / timeout (`3000 ms`) | Fallback walk estimate via Haversine distance × `1.35` urban detour factor ÷ `4.8 km/h` (explicitly tagged `'estimated'`); Drive marked unavailable. | Shows estimated walk time (clearly labeled *"Approx. walk"*) + live transit arrivals if available; actionable Retry button. |
| **All upstream providers fail simultaneously** | All `Promise.allSettled` entries `!ok` | Return explicit **HTTP 503** with structured `{ code: 'UPSTREAMS_UNAVAILABLE', retryAfterSec }` (never HTTP 200 `{}`). | Clean actionable error state with one-tap Retry and zero raw stack traces. |
| **Optional Phase 2 Jev or Gemini alert call slow (>400 ms), errored, or low confidence (<0.70)** | Timeout + `confidence` check | Silently discard AI override; emit `fallbackUsed: true` in structured log; return deterministic scorer output. | Zero user-visible error or delay; user gets the deterministic recommendation seamlessly. |
| **Invalid coordinates / out-of-GTA query / bad payload** | Shared Zod/Valibot validation at Hono boundary | Return **HTTP 400** with field-level validation code before calling any paid upstream API. | Inline prompt asking user to pick a valid GTA origin/destination. |

---

### 3.5 Caching, Rate-Limiting & Secret Management

1. **ToS-Aware Caching Split (Aligned with `02-apis-and-data.md` Verified Terms):**
   - **Open Transit Feeds (TTC `gtfsrt.ttc.ca` / `bustime.ttc.ca`, GO Open Data `api.openmetrolinx.com`, YRT/VIVA `rtu.york.ca`):**
     - Cache TTC/YRT snapshots in Cloudflare's Edge Cache / Workers KV for **15–30 seconds** (`Cache-Control: s-maxage=20, stale-while-revalidate=30`) with a **0-entity flapping guard** (ignore empty 0-entity snapshots from flaky feeds like `gtfsrt.ttc.ca/trips/subway` rather than overwriting the last good snapshot).
     - Cache **GO Transit / Metrolinx** server-side for **45–60 seconds** with strict request coalescing—Metrolinx publishes no numeric quota but manually revokes/strips key capabilities on "extensive calls."
   - **Transit Service Alerts:** Cache raw alerts (`gtfsrt.ttc.ca/alerts/all`, ~22 KB) for **2–5 minutes**; if Phase 2 normalizes alert text via Gemini Flash-Lite or Jev, cache normalized output by `sha256(alertText)` for **15–60 minutes**.
   - **Google Maps Platform (Routes / Places New — Service Specific Terms 6.1/15.1/20.1 & 6.2/15.2/20.2):**
     - **Route/ETA caching is strictly forbidden** (only `place_id` may be cached indefinitely and `lat`/`lng` up to 30 days). Map-free text/card display *is* permitted with Google Maps attribution + Terms/Privacy links, while displaying Google data on a non-Google basemap is forbidden.
     - Under post-March 2025 per-SKU caps, MVP stays **$0/mo for ~5,000 full 3-mode comparisons/mo** by pairing `Autocomplete Session Usage` (unlimited) + `Place Details Essentials` (`id,location,formattedAddress`, 10k free — **never request `displayName`**, which upgrades the SKU to $17/1k Pro) + `Compute Routes Essentials` (`WALK` + `TRANSIT`, 10k free) + `Compute Routes Pro` (`DRIVE` `TRAFFIC_AWARE`, 5k free).
     - Protect quota via explicit user-triggered `/api/compare` calls, client input debouncing (`>= 300 ms`), and Places session-token bundling.
2. **Abuse & Budget Protection:**
   - **Per-IP Rate Limiting:** Apply Cloudflare Rate Limiting / Worker limiter (e.g., 20 comparisons/minute per IP) so bots or runaway tabs cannot exhaust Google Maps or AI credits.
   - **Hard Budget Circuit Breakers:** Set billing caps/alerts in Google Cloud Billing and Cloudflare Workers Paid (hard spending limit supported natively), plus a lightweight daily API counter in KV that gracefully disables non-essential paid lookups (like optional AI enrichment) before budgets are exceeded.
3. **Zero-Leak Secret Management:**
   - All API keys (`GOOGLE_MAPS_API_KEY`, `METROLINX_API_KEY`, optional `GEMINI_API_KEY` / `TYPESAFE_API_KEY`) live **exclusively on the server** as encrypted Cloudflare Worker Secrets (`wrangler secret put` / GitHub Actions secrets for CI).
   - Separate secret scopes for **Production** vs. **Worker Previews** (with lower quota keys or recorded fixtures in PR previews so PR tests never risk production budgets).
   - Never bundle keys into Vite (`VITE_*` reserved strictly for non-secret public config), never commit `.env`, and **strip/redact query parameters (especially Metrolinx `?key=` and any upstream URL query string)** from all logs and error payloads so credentials can never leak.

---

### 3.6 Phased Evolution Path (Zero Premature Complexity)

| Phase | Product & Architectural Scope | Hosting / Data / AI Footprint | Target Infra Cost |
| :--- | :--- | :--- | :--- |
| **Phase 0: Research & Prototype** *(Current)* | Validate requirements, API ToS/keys, mobile UX prototype, and Playwright E2E harness. | Static prototype + live API verification spikes. | **$0/mo** |
| **Phase 1: Stateless MVP (v1)** | Cloudflare Workers + Hono + Vite React TS; guest-first (no auth, no DB); Walk + Transit + Drive comparison via Google Routes + lightweight TTC alerts (`gtfsrt.ttc.ca/alerts/all`, ~22 KB); pure deterministic generalized-time scorer + plain-English templates; PR Worker Previews + Playwright E2E + repo-native golden eval suite. | Workers Free + Edge Cache/KV Free; Google Maps free monthly tier (~5k full 3-mode comparisons/mo) + TTC alerts; structured JSON logs. | **$0/mo** |
| **Phase 2: Multi-Agency GTA & Optional Smart Judgment** | Add full ~594 KB TTC surface GTFS-RT (`bustime.ttc.ca/gtfsrt/{trips,vehicles}`) via Cron Trigger Worker or Workers Paid + stop-scoped GO Transit (`Stop/NextService`, 45–60s cache) + YRT/VIVA GTFS-RT behind `TransitProvider`; add weather; benchmark **cached Gemini Flash-Lite alert normalization** and/or **Jev hybrid scoring** against the golden eval suite (ship only if measurable win). | Workers Free (if light) or **$5/mo Paid** (recommended for full GTFS-RT decoding); existing Gemini credits (or tiny prepaid Jev balance if proven better). | **$0–$5/mo** |
| **Phase 3: Scale & Optional Personalization** | Only if user-validated: add Cloudflare **D1** (SQLite) for saved home/work stops or anonymous commute preferences; add Cloudflare **Cron Trigger Worker** every 30 s to pre-parse regional GTFS-RT feeds into KV/R2 (keeping user requests <2 ms CPU and ultra-fast). | Workers Paid + D1/R2 (pennies/mo) + optional OTel export if traffic warrants. | **$5–$15/mo** |

---

## 4. Confirmed Constraints vs. Open Decisions for User Sign-Off

To avoid making silent architectural assumptions, here is the clean boundary between confirmed inputs and decisions requiring owner sign-off before Phase 1 implementation begins:

### Confirmed Constraints
- Solo side project; simple, explicit, human-readable code; no premature abstractions or error-swallowing `try/catch`.
- Mobile-first web browser tool (no native iOS/Android app); Light + Dark themes only.
- Compare Walk vs. Public Transit (TTC first or multi-agency GTA: TTC, GO Transit, VIVA) vs. Drive.
- Start on free / low-cost tiers where practical; existing Google Gemini credits available.
- No agentic architecture unless clearly superior to simpler deterministic/decision logic (evaluated above: **rejected** for core flows).

### Open Decisions Requiring User Sign-Off
1. **Primary Hosting Choice:** Confirm **Option A (Cloudflare Workers + Hono + Vite React)** vs. **Option B (Vercel + Next.js/Vite)**—especially weighing Cloudflare's commercial-safe free tier + $5/mo cap against Vercel's zero-config DX if you already prefer Next.js.
2. **MVP Transit Scope & Auth:** Confirm **stateless guest-first MVP** (zero database, zero login—saved places stored in browser `localStorage` if desired) and whether MVP v1 starts with **TTC + Walk + Drive** before adding GO Transit & VIVA in Phase 2 (see also [`01-requirements-and-audit.md`](./01-requirements-and-audit.md)).
3. **Phase 2 Unstructured Alert Intelligence (Gemini vs. Jev vs. Pure Rules):** Confirm shipping **100% deterministic scoring in MVP v1**, then deciding in Phase 2 whether to use your **existing Gemini credits** (cached Flash-Lite alert normalization) or fund a small **TypeSafe Jev** balance to benchmark hybrid scoring on the golden eval suite.
4. **Local Toolchain Preference:** Confirm **Bun** (for fast local installs/scripts/evals, keeping code Web-Standards compatible) vs. **Node 22 LTS + pnpm** (for single-runtime parity with Playwright and CI).

---

## 5. Verified Reference Sources

- **Legacy Codebase Inspected:**
  - Legacy `controllers/appController.js` (`L1–L329`)
  - Legacy `package.json` (`L1–L62`)
- **TypeSafe AI / Jev Documentation (Verified Dec 2026):**
  - TypeSafe Docs (`System One`, `Choice`/`Score`/`Noul`/`Box` primitives, RLCD confidence, pricing, latency, `@typesafe-ai/sdk`): `https://docs.typesafe.ai` and `https://typesafe.ai`
- **Cloudflare Workers Platform Documentation (Verified Dec 2026):**
  - Limits, Pricing & Spend Caps: `https://developers.cloudflare.com/workers/platform/limits/` & `https://developers.cloudflare.com/workers/platform/pricing/`
  - Static Assets & Vite Plugin: `https://developers.cloudflare.com/workers/vite-plugin/`
  - Node.js Compatibility (`2026-08-04` default `nodejs_compat`): `https://developers.cloudflare.com/workers/runtime-apis/nodejs/`
  - Worker Previews & Workers Builds: `https://developers.cloudflare.com/workers/configuration/previews/`
  - Workers KV Free Tier Limits: `https://developers.cloudflare.com/kv/platform/limits/`
- **Vercel Platform Documentation (Verified Dec 2026):**
  - Hobby & Pro Plan Limits / Non-Commercial Policy: `https://vercel.com/docs/plans/hobby` & `https://vercel.com/pricing`
  - Fluid Compute & Cold Start Architecture: `https://vercel.com/docs/fluid-compute`
  - Bun Runtime (Public Beta): `https://vercel.com/docs/functions/runtimes/bun`
- **Google Gemini API Documentation (Verified Dec 2026):**
  - Unified TypeScript SDK (`@google/genai`) & Official Model Pricing (`Flash-Lite` / `Flash` tiers, AI Studio free-tier privacy vs. paid tier): `https://ai.google.dev/gemini-api/docs/pricing`
- **LangSmith Pricing & Observability Documentation (Verified Dec 2026):**
  - Developer (Free: 1 seat, 5k traces/mo, 14-day retention) vs. Plus ($39/seat/mo): `https://www.langchain.com/pricing`
