# 01 — Legacy Codebase Audit & Requirements Review

**Project:** Walk-or-Wait (forked from `walk-wait/WalkWaitApp` at `https://github.com/LuckyP86H/walk-or-wait`)<br>
**Status:** Pre-rearchitecture discovery (v2 forensic & cross-document reconciled edition; zero application code or dependency changes made)<br>
**Scope:** Full forensic audit of the 2019 prototype, endpoint-by-endpoint security/failure matrix, quantitative dependency & dead-code inventory, `README.md` cross-check, rigorous separation of confirmed requirements vs. open questions, cross-document reconciliation against `02-apis-and-data.md` & `03-architecture-and-decision-model.md`, machine-testable requirements with traceability matrix, focused MVP v1 scope proposal, and Phase 0 pre-build remediation runbook.

> **Security Note:** `.env` exists in the repository root and was **never read, printed, or inspected** during this audit. Its git tracking status was verified via metadata only (`git ls-files .env`).

---

## Executive Summary

1. **The 2019 prototype cannot currently run out of the box.** Even before hitting any external API, the backend fails to parse (`SyntaxError` in `controllers/appController.js:321`), fails to initialize models (`sequelize.import` was removed in `sequelize@6.0.0`, breaking `models/index.js:29`), and depends on the defunct `restbus.info` third-party proxy and the legacy Google Maps Distance Matrix API (End of Sale for new projects as of October 2026).
2. **The legacy "statistical" model is random jitter, not real transit modeling.** `controllers/appController.js` draws uniformly random integers `1..9` on every request and feeds them into `binomialProbability(10, s, 0.5)`, inflating bus ETA by an arbitrary 1%–25% with zero empirical basis, corrupting the `999999` no-bus sentinel, and feeding a 15-row truth table that omits one boolean case and can recommend waiting for a slower bus.
3. **Auth and MySQL exist only as scaffolding for an obsolete stop-scraping workaround.** End users never log in; `models/Favorite.js` is completely unused. Passport/JWT + MySQL exist solely to mirror static TTC route/stop tables from `restbus.info` — and the admin seeding endpoint (`GET /admin/busDb/routes`) has no server-side auth middleware anyway.
4. **Over half of the repository is dead code or untouched boilerplate, plus 6.9 MB of stale build artifacts.** Across 56 non-build text files (`4,807` `wc -l` lines across 145 commits from `2019-06-28` to `2019-07-18`), **54.9%** (`2,638` lines) is untouched CRA boilerplate or dead/unreferenced files, while `client/build/` commits 53 compiled 2019 assets (`6.9 MB`).
5. **Immediate security hygiene finding:** `.env` is tracked in Git (`git ls-files .env`) and missing from root `.gitignore`; `config/passport/jwtConfig.js:2` hardcodes `'jwt-secret'`; and 83 active `console.log` statements include raw JWTs (`authController.js:57`), raw user GPS coordinates (`appController.js:11`), and HERE API keys in dead code (`routes/apiroutes.js:15`).
6. **Cross-document breakthrough (verified in `02` & `03`):** Google Maps Service Specific Terms (`6.1`, `15.1`, `20.1`) **explicitly permit map-free UI** (with attribution + legal links) while **forbidding non-Google maps** (`6.2`, `15.2`, `20.2`) and **forbidding route/ETA caching**. Using strict `Essentials` field masks (`id,location,formattedAddress` — avoiding the `$17/1k` `displayName` Pro trap) supports **~5,000 free 3-mode comparisons/month ($0/mo)** on Cloudflare Workers Free, while TTC subway GTFS-RT (`gtfsrt.ttc.ca/trips/subway`) **intermittently flaps between live entities and 0-entity snapshots** — mandating zero-entity cache protection in the requirements baseline.
7. **Recommendation:** Treat the 2019 codebase as a **reference artifact to discard and replace cleanly**, preserving only the core commuter question and lean single-flow ethos. Do not incrementally patch the Node 10 / CRA 3 / Sequelize / `restbus.info` stack.

---

## Part 1: Legacy Codebase Forensic Audit

### 1.1 Exact Current Architecture & Runtime Behavior

The repository is currently at upstream commit `521b4fa` (`Merge pull request #43 from walk-wait/passport`, `2019-07-18`), with only `README.md` updated locally.

| Layer | Files | Current Technology & Behavior |
|---|---|---|
| **Server entry** | `server.js` | Express 4.17 on `PORT \|\| 3001`, wide-open `Cors()`, `body-parser`, `morgan`, `passport.initialize()`, static serving of `client/build` in `NODE_ENV=production`, `db.sequelize.sync({ force: false })` before `app.listen`. |
| **API routing** | `routes/index.js`, `routes/api/*`, `routes/admin/*` | Mounts `/api/bus/*`, `/api/app/*`, `/api/auth/*`, `/admin/busDb/*`, and catch-all `client/build/index.html`. |
| **Core logic** | `controllers/appController.js` | `findNearBy` proxies `restbus.info` nearby predictions; `findStops` queries MySQL `stop` + `Route` for downstream stops; `search` calls `restbus.info` tuple predictions + MySQL stop coordinates + Google Distance Matrix walking duration, adds random binomial noise, runs `getTravelMode`, returns `{ bus, walk, travelMode }`. |
| **Admin seeding** | `controllers/adminController.js` | `createAllRoutes` scrapes all TTC routes and per-route stops/directions from `http://restbus.info/api/agencies/ttc/routes` and inserts them into MySQL via nested `forEach` + `findOrCreate`. |
| **Auth & DB** | `config/passport/*`, `config/mysql/config.js`, `controllers/authController.js`, `models/*` | Passport Local (`register`, `login`) + Passport JWT (`jwt`), bcrypt (12 rounds), Sequelize models `User`, `Route`, `stop`, and unused `Favorite`. Production expects `JAWSDB_URL` (Heroku MySQL add-on). |
| **Frontend** | `client/` (`react@16.8.6`, `react-scripts@3.0.1`, `mdbreact@4.16.0`) | 6 routes: `/` (`Main`), `/about` (`About`), `/signin` (`Signin`), `/signup` (`Signup`), `/admin` (`Admin`), catch-all (`404`). Dark-only (`#212121`) UI using Material Design Bootstrap. |
| **Dead / Scratch files** | `routes/apiroutes.js`, `controllers/insertHelper.js`, `tests.js`, `models/Favorite.js`, `client/src/utils/tokenUtils.js`, `client/src/components/Alert/*` | Leftover bootcamp drafts, unused helpers, and commented-out pseudo-tests never executed or rendered in active flows. |

**End-to-End Commuter Flow (as coded in `client/src/pages/Main/index.js`):**
1. User taps the target icon (`components/Start/index.js:11`) -> browser `navigator.geolocation.getCurrentPosition`.
2. Client calls `GET /api/bus/latlon/:lat/:lon` -> server calls `http://restbus.info/api/locations/:lat,:lon/predictions` -> populates `Start...` `<select>` with nearby TTC bus/streetcar routes and stops.
3. User picks a boarding stop -> client calls `GET /api/bus/nextstops/:route/:direction/:id` -> server queries MySQL `stop` joined to `Route` and slices stops after `id` -> populates `Arrive...` `<select>` with downstream stops on that **same single route**.
4. User picks an arrival stop and clicks `Submit` -> client calls `GET /api/app/search/:route/:origin/:destination/:terminal/:previous`.
5. Server fetches `restbus.info` tuple predictions, looks up both stop coordinates in MySQL, queries Google Distance Matrix (walking mode, **stop-to-stop**), perturbs `busData.eta` with random `binomial-probability` output, classifies into `'walk'`, `'wait'`, or `'cab'`, and returns JSON.
6. Client replaces the form with a single giant full-height button (`components/walkWaitBtn.js`) colored green (`walk`), red (`wait`), or yellow (`cab`).

---

### 1.2 Quantitative Repository & Dependency Forensics

#### A. Codebase Signal-to-Noise Breakdown
Measured across all 56 non-build, non-lock, non-binary, non-`.env` repository files (`4,807` `wc -l` lines; 145 historical commits between `2019-06-28` and `2019-07-18`):

| Category | Files | `wc -l` Lines | % of Repo Text | Evidence |
|---|---:|---:|---:|---|
| **Untouched CRA boilerplate** | 3 | 2,323 | 48.3% | `client/README.md` (2,154), unregistered `client/src/serviceWorker.js` (135), unused `.App-logo-spin` `client/src/App.css` (34). |
| **Dead / unrendered source files** | 7 | 315 | 6.6% | `controllers/insertHelper.js` (116), `routes/apiroutes.js` (76), `tests.js` (51), `client/src/components/Alert/{index.js,style.css}` (27), `client/src/utils/tokenUtils.js` (25), `models/Favorite.js` (20). |
| **Auth / Admin / MySQL scaffolding** | 17 | 975 | 20.3% | `Admin`, `Signin`, `Signup`, `AdminAPI`, `adminController`, `authController`, `passport`, `jwtConfig`, `mysql/config`, `models/{Route,Stop,index,schema.sql,user}`, `routes/admin/*`, `routes/api/auth.js`. |
| **Active commuter product logic** | 9 | 632 | 13.1% | `controllers/appController.js` (329), `client/src/pages/Main/index.js` (191), `Start`/`End`/`walkWaitBtn` + `Start/style.css` (79), `API.js` (13), `routes/api/{app,bus}.js` (20). |
| **App chrome, routing shell & config** | 20 | 562 | 11.7% | `server.js`, `routes/{index,api/index}.js`, `App.js`, `App.test.js`, `Nav`, `Footer`, `About`, `404`, `index.*`, `pageStyle.css`, `public/*`, `package.json`, `.gitignore`, `README.md`, `LICENSE`. |
| **Committed build artifacts (excluded above)** | 53 | — (`6.9 MB`) | — | Stale 2019 Webpack bundles tracked under `client/build/` (`client/.gitignore` commented out `# /build`). |

#### B. Dependency Inventory (Verified Static Import Scan)

| Package (`package.json` / `client/package.json`) | Declared Version | Active Imports | Audit Verdict |
|---|---|---:|---|
| **Root `node` / `npm` engines** | `10.15.0` / `6.9.0` | — | **EOL (April 2021)** — discard; target modern TS / Web Standards (`03`). |
| **`sequelize`** | `^6.0.0` (locked `6.0.0`) | 1 (`models/index.js`) | **Fatal mismatch** — removed `sequelize.import()` used at `models/index.js:29`. |
| **`cookie-parser`**, **`express-session`**, **`session-memory-store`** | `1.4.4`, `1.16.2`, `1.0.0` | **0 each** | **Dead dependencies** — installed, never required; `session-memory-store` is also unsafe in prod. |
| **`binomial-probability`** | `^1.0.0` | 1 (`appController.js`) | **Discard** — misused as random jitter generator. |
| **`moment`** | `^2.24.0` | 1 (`appController.js`) | **Legacy maintenance mode** — replaced by native `Intl.DateTimeFormat` (`America/Toronto`). |
| **`axios`** (root) | `^0.19.0` | 4 (backend) | **Outdated (known CVEs)** — native `fetch()` replaces it with zero dependency weight. |
| **`body-parser`** | `^1.19.0` | 1 (`server.js`) | **Redundant** since Express 4.16+. |
| **`passport` / `passport-jwt` / `passport-local` / `jsonwebtoken` / `bcryptjs` / `mysql2`** | `0.4.0` / `4.0.0` / `1.0.0` / `8.5.1` / `2.4.3` / `1.6.5` | 1–6 (`mysql2` via Sequelize dialect) | **Discard** — entire auth + MySQL stack exists solely for obsolete admin stop scraper. |
| **`if-env`** | `^1.0.4` | 0 (CLI in `scripts.start`) | **Legacy Heroku script helper** — discard. |
| **Client `react` / `react-dom` / `react-scripts` / `react-router-dom`** | `16.8.6` / `3.0.1` / `5.0.1` | 2–20 | **Obsolete CRA 3 / Webpack 4** — fails on Node 18+/20+ OpenSSL 3 without legacy flags; replace with Vite + React 19 + TS (`03`). |
| **Client `mdbreact`** | `^4.16.0` | 10 | **Discard** — heavy Bootstrap + FontAwesome + MDB bundle for a 2-input form. |
| **Client `base-64`** | `^0.1.0` | **0** | **Dead dependency** — only used in commented-out `Admin/index.js:46`. |
| **Client `axios`** | **MISSING** | **5** (`API`, `AdminAPI`, `Admin`, `Signin`, `Signup`) | **Broken dependency boundary** — absent from `client/package.json` & `client/package-lock.json` (`0` occurrences); only resolved via parent `node_modules` hoisting. |

---

### 1.3 Fatal Startup & External Dependency Blockers

| # | Severity | Location | Verified Defect |
|---|---|---|---|
| 1 | **Fatal (Parse Crash)** | `controllers/appController.js:320-329` | Unused `function coeff(n, k)` redeclares its own parameters (`const n = 2;` L321, `const k = 1;` L322) and leaks implicit global `x` (L327). Verified with `node --check`: crashes immediately with `SyntaxError: Identifier 'n' has already been declared` when required. |
| 2 | **Fatal (Runtime Crash)** | `models/index.js:29` vs `package.json:55` & `package-lock.json` | Commit `c501afe` bumped `sequelize` to `6.0.0` (locked in `package-lock.json`), which removed `sequelize.import()`. Starting the server throws `TypeError: sequelize.import is not a function`. |
| 3 | **Fatal (Dead Upstream)** | `controllers/appController.js:10,118,120,196`; `controllers/adminController.js:8` | Hardcoded plaintext `http://restbus.info/...` calls. Verified dead (`NXDOMAIN`); Open Toronto also retired the underlying NextBus XML dataset (`02-apis-and-data.md`). |
| 4 | **Obsolete Upstream** | `controllers/appController.js:265` | Calls legacy Google Maps Distance Matrix API (`/maps/api/distancematrix/json`), designated **Legacy** in March 2025 and **End of Sale** for new Google Cloud projects in October 2026 in favor of the Google Maps Routes API. |
| 5 | **Broken Standalone Build** | `client/package.json`, `client/package-lock.json` | `axios` is imported by 5 client files yet undeclared in `client/`, breaking any isolated frontend install/build; CRA 3 (`react-scripts@3.0.1`) is incompatible with modern Node OpenSSL defaults. |

---

### 1.4 Detailed Audit of `controllers/appController.js`, `adminController.js` & `binomial-probability`

The core recommendation engine has compounding mathematical, logical, and reliability defects:

1. **Random Noise Masquerading as Probability (`appController.js:60-85`):**
   - Lines `64` and `81` invoke `Math.random();` and discard the result.
   - Line `66` (`rhp = Math.floor(Math.random()*9)+1`) and line `82` (`s = Math.floor(Math.random()*9)+1`) draw uniformly random integers `1..9` on **every request**.
   - Line `83` computes `busData.eta = Math.round(busData.eta * binomialProbability(10, s, 0.5) + busData.eta) + rushHour`. Because $P(X=s)$ for $\text{Binomial}(10, 0.5)$ ranges from $0.0098$ ($s=1,9$) to $0.2461$ ($s=5$), each request inflates the bus ETA by a random 1%–25% with **zero empirical data** (no historical headway variance, route reliability, crowding, or vehicle GPS speed). Two identical queries 1 second apart can flip between `walk` and `wait`.
   - Line `69` contains `Math.floor(Math.random())+1`, where `Math.floor(Math.random())` is mathematically always `0`, collapsing to a constant `+1`.
   - Lines `60` & `68` evaluate `moment().format('h' + 'a')` in the **server's local timezone** (UTC on most cloud hosts, not `America/Toronto`) and check `'9am'`, `'1pm'`, `'5pm'`, `'6pm'`, `'7pm'` — missing 8am rush, arbitrarily penalizing 1pm, and ignoring weekends/holidays.
2. **Sentinel Corruption (`appController.js:83,90`):**
   - `busTime()` uses magic number `999999` for "no bus" (`L209`, `L214`, `L221-L222`, `L229-L230`). Line `83` multiplies `busData.eta` by `1 + binomialProbability(...)`, turning `999999` into $> 1{,}000{,}000$. Consequently, `busData.eta === 999999` on line `90` **always fails**! When `nextBus` is valid but `atDestinationTime` is `999999` (`L209`, `L214`), `noBusCondition` silently becomes `false`.
3. **Incomplete & Irrational Truth Table in `getTravelMode` (`appController.js:282-317`):**
   - Inputs: `a` (`walkData < 20`), `b` (`busData.eta >= walkData`), `c` (`busData.bunch`), `d` (`noBusCondition`).
   - Only **15 of 16** boolean combinations are handled. Case `a && !b && !c && d` is missing and returns `""` (rendering an empty, broken result card in `walkWaitBtn.js`).
   - Rule `bus2` (`!a && b && !c && !d`, `L285`) recommends **`wait` whenever walking takes $\ge 20$ minutes and a non-bunched bus exists — even if the bus ETA is much slower than walking** (e.g., 22-minute walk vs. 50-minute bus wait -> tells user to `wait`).
   - Recommends `'cab'` with **zero** driving, traffic, or rideshare ETA/cost data.
4. **Upstream Parsing & Logic Bugs in `busTime()` & `walkTime()`:**
   - **String truthiness bug (`L142`):** `if (terminal && origin === previous)` treats `req.params.terminal` (always a string, `"true"` or `"false"`) as boolean; `"false"` is truthy in JS!
   - **Cross-array index typo (`L160`):** Guards `busTimes.data[0].values.length >= 2` (`L157`) but indexes `data[0].values` using `busTimes.data[1].values.length - 2`, causing wrong indices or `TypeError` when the two stops have different prediction counts.
   - **Unassigned variable (`L201`):** In the `busTimes.data.length === 1` branch, `nextVehicleId` is never assigned (`undefined`), so `findIndex(bus => bus.vehicle.id === nextVehicleId)` always returns `-1`, unconditionally marking `atDestinationTime = 999999`.
   - **Tuple order assumption (`L138-L139`):** Hardcodes `data[1]` as origin and `data[0]` as destination without checking `stop.id`.
   - **Hardcoded unused flag (`L238`):** `noBus: false` is never updated to `true`.
   - **Fragile bunching heuristic (`L170`):** `values.length > 4 && index === -1` mistakes high-frequency corridors or long trips for bunching.
   - **Brittle duration parsing (`walkTime`, `L270-L277`):** Splits human-readable `duration.text` (`"1 hr 5 mins"`) instead of reading numeric `duration.value` (seconds). Misses singular `"hr"` and `"day"`, and returns `NaN` on exact-hour strings like `"1 hour"` where `walkTimeData[2]` is `undefined`.
   - **Stop-to-stop blind spot:** Measures walk duration only between the two chosen TTC stops — ignoring walking from the user's real location to the boarding stop, walking from the alighting stop to the final destination, transfers, subways, GO Transit, VIVA, and driving.
5. **Error Swallowing, Sequential Latency & Scraper Bugs:**
   - `busTime` (`L123-L125`), `findLatlon` (`L253-L255`), and `walkTime` (`L266-L268`) all catch errors and `return error` instead of throwing. Downstream code crashes trying to dereference `.dataValues` or `.rows`, and `search` responds with `res.json(error)` at **HTTP 200 OK** (`L103`) — risking serialization of Axios error configs containing `process.env.API_KEY` from the URL (`L265`).
   - `findStops` (`L14-L40`) has no `ORDER BY` (relies on MySQL insertion order), returns *all* stops if `stopId` is not found (`slice(-1 + 1)` = `slice(0)`), and lacks `.catch()`.
   - `search` (`L50-L57`) awaits 4 external/DB calls sequentially instead of parallelizing bus and coordinate/walk lookups.
   - `controllers/adminController.js` leaks undeclared global variables `route` and `routeTitle` (`L11-L12`), mutates shared `stops` objects in-place across overlapping directions (`L41-L45`) while firing unawaited `db.stop.findOrCreate` writes (`L47-L50`), and never sends an HTTP response (`res.json`/`res.end`).

---

### 1.5 Endpoint-by-Endpoint Legacy Security & Failure Matrix

| Route | Handler | Auth | Input Validation | Error Handling | Key Risks / Defects |
|---|---|---|---|---|---|
| `GET /api/bus/latlon/:lat/:lon` | `appController.findNearBy` (`L9-L13`) | None | None (raw path interpolation into `restbus.info` URL) | **None** (unhandled rejection) | Logs raw user GPS `lat, lon` to stdout (`L11`); SSRF/path-injection into upstream URL; defunct upstream. |
| `GET /api/bus/nextstops/:route/:direction/:id` | `appController.findStops` (`L14-L40`) | None | None | **None** (no `.catch()`) | No SQL `ORDER BY`; missing `stopId` returns full stop table (`slice(0)`); relies on stale MySQL snapshot. |
| `GET /api/app/search/:route/:origin/:destination/:terminal/:previous` | `appController.search` (`L41-L106`) | None | None (`undefined` / `NaN` accepted) | Swallows sub-errors, returns **HTTP 200** `res.json(error)` (`L103`) | Random binomial jitter, `999999` sentinel corruption, 15/16 truth table, possible Axios `API_KEY` exposure in error payload, sequential waterfall. |
| `GET /admin/busDb/routes` | `adminController.createAllRoutes` (`L7-L137`) | **NONE** (unprotected!) | None | **None** (no `.catch()`, never sends response) | Anyone can trigger unthrottled scrape + DB write flood; leaks globals (`L11-L12`); mutates shared stop objects (`L43-L44`). |
| `POST /api/auth/signup` | `authController.signup` (`L7-L36`) | **Public** (no admin gate) | Basic Sequelize `isEmail` only | Returns HTTP 200 on duplicate email | Registers **any** caller as `"an admin"` (`L30`); no password strength rules; calls `req.logIn` without session middleware. |
| `POST /api/auth/signin` | `authController.signin` (`L37-L66`) | Public | None | Returns **HTTP 200** plaintext on failure (`L45`) | Signs non-expiring JWT with hardcoded `'jwt-secret'`; logs raw JWT to stdout (`L57`); HTTP 200 error tricks `Signin/index.js:44` into storing `undefined` and redirecting to `/admin`. |
| `GET /api/auth/user` | `authController.findUser` (`L67-L89`) | Passport JWT (`'jwt-secret'`) | None | Returns HTTP 200 plaintext on failure (`L79`) | Hardcoded JWT secret allows trivial offline token forgery; logs `jwt_payload` (`passport.js:97`). |
| *(Dead file)* `routes/apiroutes.js` | Unmounted (`app.post(...)`) | None | None | References undefined `app`, `error`, `startingStop`, `db.Arrival`, `db.Walk` | Logs HERE API URL with `APP_ID` & `APP_CODE` (`L15`); delete outright. |

**Cross-Cutting Security & Secret Hygiene Findings:**
- **Tracked `.env` (Critical):** `git ls-files .env` confirms `.env` is committed to Git; root `.gitignore` only lists `node_modules`. *(File contents were NOT read.)*
- **Hardcoded Credentials:** `config/passport/jwtConfig.js:2` (`secret: 'jwt-secret'`); `config/mysql/config.js:4-5` (`root`/`root`) plus misconfigured `test.database: "3306"` (`L14`).
- **83 Active `console.log` Calls:** Across `server.js`, `routes/`, `controllers/`, `config/`, and `client/src/`, debug logging leaks raw JWTs (`authController.js:57`), decoded JWT payloads (`passport.js:97`), raw user GPS coordinates (`appController.js:11`), and API key query strings (`routes/apiroutes.js:15`).
- **Broken Client Auth Contract:** `Signin/index.js:53-54` checks `'bad username'`/`'passwords do not match'` while `passport.js` sends `'Email not found.'`/`'Password does not match our records.'`; `Admin/index.js:66` checks string `'undefined'` instead of falsiness; `tokenUtils.js` uses `'jwt-token'` + `_id` and is never imported.

---

### 1.6 Frontend (`client/`) UX, Mobile & Quality Audit

- **Theme & Mobile Ergonomics:** Hardcoded dark-only `#212121` layout (`App.js:16`, `Nav/index.js:27`); no light theme (poor outdoor daytime visibility at bus stops). Bundles heavy `mdbreact` + Bootstrap + FontAwesome CSS for 2 dropdowns and a button.
- **Geolocation-Only Lock-In:** No manual origin/address input. If the user denies GPS permission (or tests on desktop), `geoError` (`Main/index.js:50-52`) only calls `console.log` — leaving an empty dropdown with zero user feedback.
- **No Loading or Validation States:** Zero loading indicators across geolocate, nearby-stop fetch, destination-stop fetch, and search. Clicking `Submit` without selections fires `/api/app/search/NaN/undefined/undefined/undefined/undefined`. `parseInt(this.state.depart.route)` (`Main/index.js:120`) strips route branch letters (e.g., `504A` -> `504`).
- **Opaque Result Presentation (`components/walkWaitBtn.js`):** Displays a single recommendation word without showing side-by-side ETAs (when recommending `walk`, it displays neither walking time nor bus arrival time!). Uses red (`#AA0114`) for `wait`, visually conflicting with "recommended action".
- **Unfinished Boilerplate & Copy Errors:** `client/public/index.html:22` still titles the page `<title>React App</title>`; `manifest.json` says `"Create React App Sample"`; committed stale `client/build/` (`6.9 MB`, 53 files); unused `Alert/index.js` leftover from a bookmarking app (with invalid `class=` JSX on `L13`); disguised admin link `<a href="/signin">Powered by:</a>` in `Footer/index.js:10`; numerous typos across `Main`, `404`, and `About`.
- **Zero Automated Test Coverage:** Root `package.json:11` `"test"` exits `1`; `tests.js` is 100% commented-out broken pseudo-Mocha; `client/src/App.test.js` is the default CRA smoke render test only.

---

### 1.7 Preserve vs. Discard Matrix

| Category | Preserve (Concept / Intent) | Discard (Legacy Implementation) |
|---|---|---|
| **Core Product** | The crisp commuter decision ("walk vs. wait for transit vs. drive") and single-screen, fast-answer simplicity. | Stop-by-stop TTC-only dropdown UX, `cab` guess without driving data, hidden `/admin` & `/signin` pages. |
| **Decision Logic** | Recognition that raw scheduled/predicted bus ETAs carry reliability risk (bunching, missed trips, headway variance) that matters alongside raw duration. | `binomial-probability` random perturbation, server-TZ rush-hour check, 15-row `getTravelMode` truth table, `999999` magic numbers. |
| **Data & Backend** | Server-side proxy pattern (keeping API keys off the client). | Express/Node 10 server, `restbus.info`, Legacy Distance Matrix endpoint, MySQL/Sequelize stop mirroring, `adminController` scraper, Passport/JWT stack. |
| **Frontend** | Mobile-first single primary flow, dark-theme support (rebuilt properly alongside light theme). | CRA 3 / React 16 / `mdbreact` / Bootstrap, committed `client/build/`, unbranded boilerplate, dead files (`tokenUtils`, `Alert`, `apiroutes`, `insertHelper`, `tests.js`). |
| **Repo & Legal** | MIT license (`LICENSE`), clean fork provenance to `walk-wait/WalkWaitApp`. | Tracked `.env`, incomplete `.gitignore`, stale `Kinla/WalkOrWait` metadata in root `package.json`. |

---

## Part 2: `README.md` Cross-Check

Every factual claim in the legacy `README.md` was verified against the repository at the time of the audit:

| `README.md` Statement | Repo Evidence | Verdict |
|---|---|---|
| Solo side project forked from `walk-wait/WalkWaitApp` | `git remote -v` confirms `origin` (`LuckyP86H/walk-or-wait`) and `upstream` (`walk-wait/WalkWaitApp`). | **Accurate** |
| Status callout: re-architecture has **not started yet**; everything on `main` is the 2019 prototype | `HEAD` (`521b4fa`) equals `upstream/master`; only `README.md` has local edits. | **Accurate — zero over-claiming** |
| Stack: React (`client/`), Node/Express (`server.js`, `routes/`, `controllers/`), MySQL/Sequelize (`models/`), Passport + JWT (`config/passport/`) | Exact paths and dependencies verified in `package.json`, `client/package.json`, and directory tree. | **Accurate** |
| Data & decision logic: `restbus.info`, Google Maps Distance Matrix API, `binomial-probability` in `controllers/appController.js` suggesting walk/wait/cab | Verified in `controllers/appController.js:4,10,69,83,265,309-313`. | **Accurate** *(minor caveat below)* |
| Limitations: Node 10 era deps, legacy third-party TTC proxy, narrow stop-by-stop TTC flow | Verified in `package.json:4-7`, `appController.js`, `client/src/pages/Main/index.js`. | **Accurate** |
| Planned Direction explicitly marked *(Not Yet Implemented)* with hedged language ("may include GO Transit, TTC, and VIVA, subject to evaluating...") | Clearly separated from current state; matches Confirmed Requirements. | **Accurate — zero over-claiming** |
| License: MIT — see `LICENSE` | Verified in `LICENSE` and `package.json:32`. | **Accurate** |

**Two Minor Non-Blocking Nuances Noted (no urgent edits needed):**
1. The "Current State" bullet uses present tense ("Fetches nearby TTC bus arrival predictions (`restbus.info`)..."), whereas the 2019 prototype cannot currently boot or fetch live predictions due to `appController.js:321`, Sequelize v6 `sequelize.import`, and `restbus.info` being defunct. Optionally adding "(no longer runnable out of the box)" would sharpen accuracy further without changing intent.
2. Root `package.json` still lists `https://github.com/Kinla/WalkOrWait` in `repository`/`bugs`/`homepage`; this will naturally be replaced when the re-architecture starts.

---

## Part 3: Rigorous Requirements Review & Cross-Document Reconciliation

### 3.1 Confirmed Requirements (`CR-01` – `CR-10`, Locked Baseline)

These requirements are explicitly established and form the non-negotiable baseline across all research documents (`02`–`05`):

| ID | Category | Confirmed Requirement |
|---|---|---|
| **CR-01** | Ownership & Scope | Solo side project focused exclusively on Walk-or-Wait (no expansion into unrelated apps or repositories). |
| **CR-02** | Delivery Platform | Simple, user-friendly, **mobile-first browser web tool** — **no native iOS or Android app**. |
| **CR-03** | Core User Problem | Help everyday travellers compare practical options right now: **walk** vs. **wait for public transit** vs. **drive**, presenting clear trade-offs and a plain-language recommendation. |
| **CR-04** | Transit Horizon | Future transit coverage may include **GO Transit, TTC, and VIVA** (GTA), contingent on official API availability, coverage, rate limits, and cost (`02-apis-and-data.md`). |
| **CR-05** | Visual Themes | Support both **Light theme** (outdoor/daytime readability) and **Dark theme** (low-light evening commute comfort). **Explicitly exclude any 3rd "eye-protection" theme.** |
| **CR-06** | Code Quality | Clear, simple, explicit, human-readable code suitable for a solo maintainer — avoid unnecessary abstractions, nested complexity, cryptic expressions, or error-swallowing `try/catch` blocks. |
| **CR-07** | Security & Secrets | Zero exposed credentials in source code, git history, client bundles, or logs; all API secrets handled server-side and injected safely per environment. |
| **CR-08** | Resilience & Cost | Resilient long-term architecture (graceful degradation when upstream APIs fail, timeout, flap, or go stale) without premature complexity; prioritize free tiers where practical (exception: user has Google Gemini credits). |
| **CR-09** | AI & Decision Discipline | Replace `binomial-probability` with a clearer, honest decision model; **do NOT add agentic features** unless they demonstrably beat simpler deterministic or structured decision logic on user value, latency, and reliability. |
| **CR-10** | Validation & Previews | Realistic end-to-end validation covering full flows, degraded/error states, and responsiveness (not primarily unit tests), plus practical feature-based preview/test environments. |

---

### 3.2 Open Questions & Unresolved Decisions (`Q1` – `Q7`, Do NOT Silently Assume)

These questions remain genuinely open and **must not be silently hardcoded** into implementation before confirmation:

| ID | Category | Open Questions | Why It Matters |
|---|---|---|---|
| **Q1** | **Mobile Browser Matrix & PWA** | Which exact iOS Safari and Android Chrome versions must be supported? Is "Add to Home Screen" / PWA manifest + installability desired, and what (if anything) should work offline? | Dictates Playwright/device test matrix (`05`), CSS/API compatibility, and whether service worker complexity is justified. |
| **Q2** | **Origin, Destination & Saved Places** | Auto-GPS on load vs. tap-to-locate? Manual address/intersection/landmark autocomplete required from day 1? Are saved places (Home / Work / station) needed in MVP, and is the app strictly **guest-first (zero login)** or should accounts exist later? | Determines Google Places/Geocoding usage (`02`), UX input layout (`04`), and whether any DB/auth layer is ever required (`03`). |
| **Q3** | **MVP v1 Modal & Agency Scope** | For MVP v1: (a) **Agencies** — Google Routes GTA transit baseline + lightweight TTC alerts first, or direct GTFS-RT feeds for TTC/GO/VIVA at launch? (b) **Modes** — Walk + Transit + Drive together in v1, or Walk + Transit first (doubling Google free-tier capacity to 10k/mo)? | Largest driver of API cost ceiling (`02`), Workers Free 10 ms CPU ceiling (`03`), and time-to-first-MVP. |
| **Q4** | **Decision Factors & Personalization** | Beyond door-to-door time and transit reliability/headway risk, which factors belong in MVP vs. later: driving **parking search time & cost**, transit **fare / rideshare cost**, live **weather** (rain/snow/cold), user **walking pace** / mobility needs, or **transfer penalty**? | Governs input schema for the deterministic decision model (`03`) and keeps the mobile UI uncluttered (`04`). |
| **Q5** | **Latency & Freshness SLOs** | What end-to-end response time is acceptable on cellular mobile connections (e.g., target p50 `< 1.5s`, p95 `< 3.5s`)? How old can cached open-data transit predictions be before the UI flags them stale (e.g., `> 60s` or `> 90s`)? | Sets upstream timeout budgets, caching TTLs (`02`, `03`), and Playwright/canary performance gates (`05`). |
| **Q6** | **Privacy & Location Retention** | Should user coordinates and origin/destination queries be strictly ephemeral (in-memory per request, stripped from all server logs and analytics), or is anonymized telemetry / saved query history ever desired? | Controls logging middleware, forbids sending raw PII/locations to third-party eval SaaS, and shapes privacy disclosure copy. |
| **Q7** | **API Budget, ToS & Traffic Limits** | Is the hard operational budget **$0/month** (strict free tiers: 5k full 3-mode comparisons/mo on Google + Cloudflare Free), or is a small capped spend (`$5/mo` Workers Paid or `$5–$15/mo` Maps headroom) acceptable? What traffic surge should IP rate limits guard against? | Controls whether full 400–600 KB GTFS-RT feeds run on Workers Free vs. `$5/mo` Paid (`03`), Drive traffic mode (`TRAFFIC_AWARE` vs. `TRAFFIC_UNAWARE`), and live-API canary cadence (`05`). |

---

### 3.3 Cross-Document Constraints Discovered in Research (`02`, `03`, Live Probes)

Before locking MVP requirements, verified 2026 findings from companion research directly resolve several uncertainties and impose concrete non-functional constraints:

| Verified External Finding | Source | Requirement Implication |
|---|---|---|
| **Map-free UI is explicitly permitted** under Google Maps Service Specific Terms (`6.1`, `15.1`, `20.1`), requiring Google Maps logo/text attribution + Terms/Privacy links; **non-Google maps are prohibited** (`6.2`, `15.2`, `20.2`). | `02-apis-and-data.md` §1.1 | Resolves Decision 2 ToS risk: a clean, fast map-free mobile card UI is 100% ToS-compliant — never combine Google ETAs with Leaflet/OSM/Mapbox. |
| **Google route/ETA caching is prohibited** (only `place_id` forever & `lat`/`lng` up to 30 days); TTC/GO/YRT Open Data feeds **allow and require** server-side caching. | `02-apis-and-data.md` §1.1–1.4 | Split caching policy strictly by provider: zero persistent route caching for Google; mandatory server-side caching/coalescing (15–60s) for TTC/GO/YRT. |
| **Google `displayName` Pro billing trap:** requesting `displayName` in Place Details bumps calls from `$5/1k` (10k free) to `$17/1k` (5k free). Session tokens (`Autocomplete Session Usage`) are unlimited free. | `02-apis-and-data.md` §1.1 | Hard cost guardrail (`NFR-07`): enforce strict `X-Goog-FieldMask: id,location,formattedAddress` and session tokens on every autocomplete flow. |
| **TTC subway GTFS-RT flaps live & omits Line 5:** `gtfsrt.ttc.ca/trips/subway` was observed flapping between **83 live `trip_update` entities** (Lines `1`, `2`, `4`, `6` — omitting Line 5) and **0-entity empty snapshots** within 3–8 seconds (`02` & `#13`/`#18`). | `02-apis-and-data.md` §1.3B & `#13`/`#18` | Hard resilience requirement (`NFR-04`): transit feed caches **must reject 0-entity snapshots** (retain last good snapshot up to 90s TTL, then degrade cleanly to scheduled + `alerts/subway`). |
| **Metrolinx manual key revocation:** GO Open Data has no numeric rate limit, but Metrolinx manually removes capabilities on "extensive calls". | `02-apis-and-data.md` §1.2 | Hard operational rule (`SEC-05`): never pass Metrolinx calls through per user; poll centrally server-side (45–60s TTL) and redact `?key=` from all logs/errors. |
| **Workers Free 10 ms CPU, `Cache-Control: private` & 25 MiB asset caps:** decoding 400–600 KB regional GTFS-RT protobufs per request risks exceeding Cloudflare Free's 10 ms CPU cap; `bustime.ttc.ca/gtfsrt/*` sets `Cache-Control: private`; and static GTFS ZIPs (27.5–63.0 MB) exceed Cloudflare's 25 MiB file limit. | `02` §1.3–1.6 & `03` §2.2 | Confirms phasing: MVP ($0/mo) uses Google Routes `TRANSIT` + lightweight `gtfsrt.ttc.ca/alerts` (`~22 KB`); Phase 2 full GTFS-RT ingestion moves to Cron/KV (explicit server cache, not default CDN) or `$5/mo` Workers Paid with CI pre-indexed static GTFS tables. |

---

### 3.4 Formal Machine-Testable Requirements & Traceability Matrix

Each MVP requirement below carries a stable ID, verifiable acceptance criteria (`Given / When / Then`), owning design doc, and verification gate (`05-testing-and-environments.md`).

#### Functional Requirements (`FR`)
| ID | Requirement | Acceptance Criteria (Given / When / Then) | Owner Doc | Verification Gate |
|---|---|---|---|---|
| **FR-01** | **Dual Origin Input (GPS + Manual Fallback)** | *Given* a mobile browser user on `/`, *when* GPS is denied, unavailable, or skipped, *then* the user can type an origin address/intersection via autocomplete and run a full comparison with zero dead ends. | `04` | Playwright E2E (GPS granted + GPS denied) |
| **FR-02** | **Low-Friction Destination Search** | *Given* a user enters a GTA destination (address, landmark, or station), *when* selecting a suggestion, *then* the request uses a single Places session token + Essentials field mask (`id,location,formattedAddress`) and resolves coordinates cleanly. | `02`, `04` | Playwright E2E + Contract/Header Assertion |
| **FR-03** | **3-Mode Door-to-Door Comparison** | *Given* valid origin & destination coordinates, *when* the user requests a comparison, *then* the server fetches **Walk**, **Transit**, and **Drive** door-to-door ETAs in parallel (`Promise.allSettled`) and returns structured comparison data for every available mode. | `02`, `03` | Backend Replay + Live Canary |
| **FR-04** | **Deterministic Ranked Recommendation** | *Given* mode options, *when* evaluated by the decision engine, *then* the exact same inputs always produce the exact same winner, score breakdown, and plain-language rationale (zero `Math.random()` jitter; e.g., never recommend a 45-min bus over a 10-min walk without an explicit disruption/penalty reason). | `03` | Golden Scenario & Property Invariant Suite |
| **FR-05** | **Scannable Trade-Off Display** | *Given* a comparison result, *when* rendered on 360px–430px mobile viewports, *then* the user sees the top recommendation, plain-English reason, and side-by-side raw door-to-door ETAs for Walk, Transit (with live vs. scheduled badge), and Drive with zero horizontal overflow. | `04` | Playwright Mobile (375×812) + Desktop E2E |
| **FR-06** | **Light & Dark Theme Parity (No 3rd Theme)** | *Given* OS preference or manual toggle, *when* switching between **Light** and **Dark** themes, *then* all text, controls, and badges meet WCAG AA contrast (`>= 4.5:1` body, `>= 3:1` UI), preference persists in `localStorage`, and **no 3rd eye-protection theme exists**. | `04` | Playwright Theme + Axe/Contrast Check |
| **FR-07** | **Partial & Degraded Mode Continuity** | *Given* one upstream fails, times out, or returns stale/empty transit data, *when* comparing options, *then* remaining modes still render with an explicit freshness/degraded banner and actionable retry (never HTTP 200 `{}` error objects or blank screens). | `02`, `03`, `04` | Fault-Injection Backend + Playwright Degraded E2E |
| **FR-08** | **Guest-First Zero-Auth Usage** | *Given* a first-time visitor, *when* opening the app, *then* all core comparison functionality works immediately with zero login, signup, or database dependency. | `01`, `03`, `04` | Playwright Clean-Context E2E |
| **FR-09** | **Required Google Attribution (Map-Free)** | *Given* Google Routes/Places data is rendered without a Google Map, *when* results are shown, *then* compliant Google Maps attribution and Terms/Privacy links are visible, and zero non-Google maps are combined with Google data. | `02`, `04` | Playwright DOM Assertion + PR Checklist |

#### Non-Functional & Security Requirements (`NFR` / `SEC`)
| ID | Requirement | Target / Invariant | Owner Doc | Verification Gate |
|---|---|---|---|---|
| **NFR-01** | **Responsiveness & Latency** *(draft SLO pending `Q5`)* | Interactive shell `< 1.5s` on 4G mobile; `/api/compare` p50 `< 1.5s`, p95 `< 3.5s`; deterministic scorer `< 5 ms`. | `03`, `05` | Playwright Timing + Live Canary |
| **NFR-02** | **Bounded Upstream Timeouts** | Every external HTTP call enforces an explicit `AbortSignal.timeout` (e.g., 3–4 s) and typed `Result<T, ApiError>` (zero swallowed errors). | `03` | Fault-Injection Timeout Tests |
| **NFR-03** | **Timezone & Unit Correctness** | All schedule/time formatting uses explicit `America/Toronto` timezone and metric units (`m`/`km`, numeric seconds converted explicitly — never string-splitting `duration.text`). | `01`, `03` | Golden Scenario Suite |
| **NFR-04** | **Flapping / Zero-Entity Feed Guard** | Cached GTFS-RT feeds reject 0-entity empty snapshots (e.g., `gtfsrt.ttc.ca/trips/subway`), retaining last valid snapshot until TTL expiry before degrading cleanly to scheduled + service alerts. | `02`, `03` | Fault-Injection Empty-Feed Test |
| **NFR-05** | **ToS-Compliant Caching Split** | Zero cross-user/persistent caching of Google route ETAs/steps; mandatory server-side caching/coalescing for open-data transit feeds (TTC 15–30s, YRT 20–30s, GO 45–60s). | `02`, `03` | Backend Contract + Code Review Gate |
| **NFR-06** | **Accessibility & Touch Ergonomics** | Keyboard-navigable controls, semantic landmarks/ARIA live regions for loading/results/errors, `>= 44×44 px` touch targets on mobile. | `04`, `05` | Playwright Keyboard + Accessibility Audit |
| **NFR-07** | **Cost & Quota Guardrails** | Strict Google Essentials field masks (`id,location,formattedAddress`, never `displayName`), server-side IP rate limiting, and GCP hard daily quota caps aligned with budget choice (`Q7`). | `02`, `03` | Contract Header Check + GCP Quota Config |
| **SEC-01** | **Zero Tracked Secrets** | `.env*` gitignored and untracked; zero hardcoded secrets/tokens anywhere in repo or client bundle. | `01`, `02` | CI Secret Scan (`gitleaks`/regex) + Bundle Check |
| **SEC-02** | **Server-Side Secret Proxy Only** | All Google Maps, Metrolinx, and future AI keys live exclusively in server/edge environment secrets (isolated per preview vs. prod). | `02`, `05` | Build Bundle Inspection + Env Audit |
| **SEC-03** | **Ephemeral Location Privacy** *(default pending `Q6`)* | User GPS coordinates and search queries are never persisted to databases, server logs, error payloads, or third-party analytics. | `01`, `03` | Log Redaction & Error-Response Schema Test |
| **SEC-04** | **Strict Input Validation & CORS** | Validate lat/lon bounds (GTA bounding box / valid WGS84), query length, and schemas via Zod/Valibot at API boundary; restrict CORS to explicit app origins (no wide-open `*`). | `03` | Backend Negative/Fuzz Validation Tests |
| **SEC-05** | **URL Query-Key Redaction** | Outbound error logs and structured telemetry strip query parameters (`?key=...`, `?api_key=...`) so Metrolinx/Google keys can never leak on upstream failures. | `02`, `03` | Fault-Injection Log Sanitization Test |

---

### 3.5 Recommended Sensible Defaults vs. Major Decisions Requiring Sign-Off

#### A. Recommended Sensible Defaults (Low-Risk, Easily Reversible)

| Topic | Recommended Default | Why Reversible & Low-Risk |
|---|---|---|
| **Auth & Storage** | **Guest-first, zero login.** Store theme preference and optional recent/saved places in browser `localStorage` only. | Eliminates DB + auth operational burden in MVP; optional sync can be added cleanly later without breaking guest usage. |
| **Browser Support** | Current + previous major release of **iOS Safari** and **Android Chrome** (360px–430px primary mobile viewports), scaling cleanly to desktop; **no offline service worker** in MVP (web manifest + clear offline error banner only). | Covers >95% of active mobile browsers without service-worker cache-invalidation bugs. |
| **Location Privacy** | **Ephemeral coordinates only.** Never store or log user GPS coordinates or search destinations. | Zero compliance/trust debt; easy permanent invariant. |
| **Units & Locale** | Metric (`m`/`km`), numeric seconds/minutes, and explicit `America/Toronto` timezone. | Eliminates the 2019 server-timezone bug (`appController.js:60`). |
| **Freshness & Degradation** | Parallel upstream fetches with 3–4 s timeouts, returning partial comparisons + `Updated Xs ago` freshness badges + 0-entity snapshot rejection. | Keeps the tool useful when any single feed fails or flaps. |
| **Latency Targets** | Draft SLOs: interactive shell `< 1.5s` (4G mobile); comparison p50 `< 1.5s`, p95 `< 3.5s`; live transit data marked stale after `90s`. | Tunable config thresholds once real API timings are measured. |

#### B. Major Decisions Requiring Explicit User Sign-Off (2–3 Options + Trade-offs)

##### Decision 1 (`DEC-01`): MVP v1 Modal & Agency Scope (`Q3`)
| Option | Scope | Pros | Cons / Risks |
|---|---|---|---|
| **Option A (Recommended)** | **Door-to-door Walk + Drive + GTA Transit baseline** (Google Routes `WALK` + `TRANSIT` + `DRIVE` + lightweight TTC `gtfsrt.ttc.ca/alerts`; add direct TTC/GO/YRT full GTFS-RT feeds in Phase 2). | Delivers the complete "walk vs. transit vs. drive" promise across TTC/GO/VIVA on day 1 while staying cleanly inside **$0/mo** Google free tiers (~5k trips/mo) AND Cloudflare Workers Free's 10 ms CPU cap. | Live bus-bunching/occupancy enrichment awaits Phase 2 direct GTFS-RT ingestion (sub-10 ms Worker Free CPU constraint for 400–600 KB protobufs). |
| **Option B** | **Walk + GTA Transit only** in MVP v1 (defer Drive `TRAFFIC_AWARE` to v1.1, or make Drive an opt-in tap). | Doubles Google Routes free-tier capacity from **5,000 -> 10,000 comparisons/month** at $0/mo. | Defers or adds one extra tap to the "vs. drive" comparison. |
| **Option C** | **Full Multi-Agency Direct Feeds from Day 1** (Walk + Drive + direct TTC + Metrolinx GO + YRT/VIVA GTFS-RT). | Maximum agency-native real-time accuracy (occupancy, bunching, GO cancellations) on day 1. | High upfront complexity (3 agency schemas, static GTFS sync, YRT form gating, Workers `$5/mo` Paid tier or Cron/KV pipeline needed immediately). |

##### Decision 2 (`DEC-02`): Origin/Destination Input & Map Presence (`Q2`, `Q7`)
| Option | Approach | Pros | Cons / Risks |
|---|---|---|---|
| **Option A (Recommended)** | **Search-first, map-free mobile comparison** (Uber-style prominent destination bar + tap-to-GPS or manual origin + scannable comparison cards + Google Maps attribution + optional "Open in Google Maps" deep link). | Fastest mobile load, zero map-panning clutter on 375px screens, clean Light/Dark parity, **verified ToS-compliant** under Google Service Specific Terms `6.1`/`15.1`/`20.1` (`02`). | No inline route map preview (relies on clear text leg summaries + external maps deep link). |
| **Option B** | **Search + compact embedded Google Map** above/alongside comparison cards. | Visual route confirmation for unfamiliar areas. | Heavier mobile payload, dark-mode map styling overhead, uses vertical viewport space (note: Maps Embed API is free, Dynamic Maps is 10k free/mo). |
| **Option C** | **Open-source geocoding/routing (OTP2 + Valhalla + MapLibre/OSM)** with zero Google Maps dependency. | Full map freedom and zero per-call vendor cost/ToS limits. | No live road traffic, weaker GTA POI search, `$100–$300+/mo` self-hosting & GTFS maintenance burden (`02` §1.5). |

##### Decision 3 (`DEC-03`): Decision Factors Beyond Travel Time (`Q4`)
| Option | Factors Included in MVP v1 | Pros | Cons / Risks |
|---|---|---|---|
| **Option A (Recommended)** | **Door-to-door ETA + Transit Reliability/Transfer Risk + Optional Driving Parking Buffer** (transparent deterministic generalized-time model with plain-English reason chips). | <1 ms latency, $0 cost, 100% repeatable and inspectable, zero extra external API dependencies. | Doesn't automatically factor in rain/snow or exact parking garage pricing yet. |
| **Option B** | Option A + **Live Weather** (precipitation/wind/cold penalty on walking & waiting). | High practical relevance in Toronto winter/rain. | Adds another external API dependency + failure mode + subjective comfort weights to calibrate. |
| **Option C** | Option B + **Monetary Cost** (PRESTO fare, parking estimate, rideshare). | Most complete trade-off picture. | Complex user-specific assumptions (car ownership vs. Uber, PRESTO transfers, variable lot rates) that clutter quick street-corner use. |

##### Decision 4 (`DEC-04`): Monthly Infrastructure & API Budget Ceiling (`Q7`)
| Option | Budget Posture | Pros | Cons / Risks |
|---|---|---|---|
| **Option A (Recommended for MVP)** | **Strict `$0/month` free tier** (Cloudflare Workers Free + Google per-SKU free caps = ~5k 3-mode trips/mo + IP rate limits + GCP hard daily quota caps; Gemini credits unused in hot path). | Zero surprise bills for a solo side project; forces disciplined API & CPU hygiene. | Hard quota caps degrade gracefully under viral spikes; full regional GTFS-RT protobuf parsing waits for Phase 2 (`$5/mo` Workers Paid). |
| **Option B** | **Low capped budget (`$5/month` Cloudflare Workers Paid + `$0–$10/mo` Maps cap)** with hard spend alerts. | Unlocks 30 s Worker CPU (enabling direct TTC/GO/YRT GTFS-RT ingestion immediately) and headroom for portfolio/public traffic. | Small recurring monthly cost on a side project. |

---

## Part 4: Focused MVP Scope Proposal (MVP v1)

### 4.1 Simplest Complete End-to-End User Flow

```text
[1. Open App (Mobile Browser 360–430px, Light/Dark, Guest-First)]
       │
       ├── Origin: Tap "Use my location" (GPS)  OR  Type address/intersection
       └── Destination: Type GTA address / landmark / station (session-token autocomplete)
       │
       ▼  (Single primary CTA: "Compare options")
[2. Server Orchestration (Parallel Promise.allSettled, 3–4s Timeouts, Secret-Safe)]
       ├── Walk ETA + distance (Google Routes Essentials)
       ├── Public Transit ETA + legs (Google Routes Essentials + lightweight TTC alerts)
       └── Drive ETA + live traffic (Google Routes Pro TRAFFIC_AWARE)
       │
       ▼
[3. Transparent Deterministic Decision Engine (<1 ms, Zero Randomness)]
       └── Generalized-time scoring + explicit penalties -> Winner + plain-English rationale
       │
       ▼
[4. Scannable Comparison Result Screen (Google Maps Attribution Included)]
       ├── Top Recommendation Banner ("Walk — 14 min · faster & avoids 504 delay")
       ├── Side-by-Side Cards: Walk | Transit (legs + live/scheduled badge) | Drive (+ parking note)
       ├── Degraded Banner if any source failed/timed out/flapped (remaining modes still shown)
       └── Actions: Refresh | Swap origin/dest | Toggle Light/Dark | Open in Google Maps
```

### 4.2 MVP v1 Boundary: In Scope vs. Explicitly Deferred

| Explicitly IN Scope (MVP v1) | Explicitly DEFERRED (Post-MVP) |
|---|---|
| Mobile-first responsive web UI (360px–430px -> desktop) | Native iOS/Android apps (permanently out of scope) |
| Light + Dark themes (`prefers-color-scheme` + toggle) | Any 3rd "eye-protection" theme (permanently excluded) |
| Guest-first usage — zero login, zero database | User accounts, authentication, cross-device sync |
| GPS origin **with full manual origin fallback** + autocomplete | Inline turn-by-turn navigation (link out to maps app) |
| Door-to-door Walk + Transit + Drive + lightweight TTC alerts | Direct heavy GTFS-RT protobuf ingestion for TTC surface bunching/occupancy, GO Transit Open Data, and YRT/VIVA (Phase 2) |
| Transparent deterministic scorer + plain-English reason chips | Optional Jev alert-severity layer / Gemini cached alert summaries (Phase 2, only if golden evals prove lift; see `03`) |
| Explicit partial/degraded, stale, loading, and error states | Live weather comfort penalties, parking garage pricing, fare calculators |
| Server-side secret proxy, IP rate limiting, zero tracked `.env` | Admin dashboard & static MySQL stop mirroring (permanently retired) |
| Playwright mobile/desktop E2E + fault-injection + preview env | Unit-test-only suites or LangSmith / agentic loops |

### 4.3 MVP v1 Validation Exit Criteria

MVP v1 is complete only when all four gates pass realistically (detailed in `05-testing-and-environments.md`):
1. **Security & Hygiene Gate (`SEC-01`–`SEC-05`):** `.env` untracked/gitignored, zero hardcoded secrets, Google/Metrolinx keys strictly server-side with URL-key log redaction, Essentials field masks enforced (`no displayName`).
2. **Complete Mobile E2E Gate (`FR-01`–`FR-09`, `NFR-06`):** Both GPS-denied manual flow and GPS-enabled flow pass in Playwright across 375×812 mobile and desktop viewports in Light & Dark themes with WCAG AA contrast, keyboard accessibility, Google attribution, and zero horizontal overflow or console errors.
3. **Degraded Resilience Gate (`FR-07`, `NFR-02`, `NFR-04`):** Fault-injected transit timeout, upstream 5xx, and 0-entity empty subway snapshot still return valid Walk + Drive comparisons with explicit status/freshness UI (never HTTP 200 error objects or blank screens).
4. **Deterministic Decision Sanity Gate (`FR-04`, `NFR-03`):** Golden GTA commute scenarios (short walk wins, bunched/delayed bus loses to walk, long suburban trip favors transit/drive, no transit available) pass invariant checks identically across repeated runs.

---

## Part 5: Phase 0 Pre-Build Hygiene Runbook & User Sign-Off Sheet

### 5.1 Phase 0 Security & Repo Hygiene Checklist (Run Before Any Re-Architecture Code)

*(Provided as a safe manual checklist — no repo files or git history were modified during research.)*
1. **Audit & Rotate Legacy Credentials:** Inspect your local `.env` privately and rotate/revoke any Google Maps, HERE, or DB keys that were ever committed in the 2019 `walk-wait/WalkWaitApp` history.
2. **Untrack `.env` & Harden `.gitignore`:**
   ```bash
   git rm --cached .env
   # Add .env, .env.*, !.env.example, client/build/, node_modules/, dist/ to root .gitignore
   ```
   *(If the fork ever held any non-public or active credentials, also rewrite history with `git filter-repo` or start a clean re-architecture branch/repo after rotating keys.)*
3. **Archive Legacy Prototype Before Clean Slate:** Tag the 2019 prototype (e.g., `git tag legacy-2019-prototype`) so the historical reference remains accessible before removing legacy Express/Sequelize/CRA 3 code and the 6.9 MB `client/build/` directory.
4. **Provision Scoped API Keys & Quotas:** Create a dedicated Google Cloud project for Walk-or-Wait with hard daily quotas aligned to `DEC-04` (Routes API + Places API New only; do **not** enable legacy Distance Matrix) and store keys solely in local untracked `.dev.vars`/`.env.local` and hosting environment secrets.

### 5.2 Quick Decision Sign-Off Sheet (Unblocks Implementation)

Confirm or adjust these 4 decisions to lock the MVP v1 spec:

- [ ] **`DEC-01` (Scope):** Option A — Walk + Drive + GTA Transit baseline (Google Routes + TTC alerts) in MVP; direct TTC/GO/YRT GTFS-RT in Phase 2 *(or choose Option B / C)*.
- [ ] **`DEC-02` (UX / Map):** Option A — Search-first, map-free mobile comparison with Google Maps attribution + external maps deep link *(or choose Option B / C)*.
- [ ] **`DEC-03` (Factors):** Option A — Door-to-door time + reliability/transfer risk + optional driving parking buffer *(or choose Option B / C)*.
- [ ] **`DEC-04` (Budget):** Option A — Strict `$0/month` free tier (Cloudflare Free + 5k/mo Google free tier) *(or Option B: `$5/mo` Workers Paid for immediate full GTFS-RT ingestion)*.
- [ ] **Sensible Defaults Confirmed (`Q1`, `Q2`, `Q5`, `Q6`):** Guest-first (no login), last-2-major mobile browsers (no offline SW), ephemeral coordinates (never logged), draft SLOs p50 `< 1.5s` / p95 `< 3.5s` / stale `> 90s`.

---

## Cross-References to Companion Research Documents

- **`02-apis-and-data.md`:** Verified 2026 Google Maps Routes/Places pricing & ToS (`6.1`/`15.1`/`20.1`, `displayName` trap), TTC GTFS-RT (`bustime.ttc.ca` & `gtfsrt.ttc.ca` + flapping subway feed), GO Transit Open Data, and YRT/VIVA GTFS-RT.
- **`03-architecture-and-decision-model.md`:** Full-stack TypeScript + Cloudflare Workers vs. Vercel + Bun evaluation, transparent deterministic generalized-time model vs. Jev by TypeSafe / Gemini / LangSmith / agentic loops.
- **`04-ux-mobile-first.md` & `ux-prototype.html`:** Mobile-first UX specification, Light/Dark WCAG AA tokens, Uber-inspired search ergonomics, and self-contained interactive prototype.
- **`05-testing-and-environments.md`:** E2E testing strategy (Frontend Playwright, Backend Live vs. Recorded/Fault-Injected, Decision/AI Golden Evals), Feature-Based Preview Environments, and real Playwright evidence on `ux-prototype.html`.
