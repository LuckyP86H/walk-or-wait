# Mobile-First UX & Design Specification — Walk-or-Wait

> **Status:** Historical research and design specification.<br>
> **Companion Prototype:** The temporary `ux-prototype.html` is no longer shipped. See the [README](../../README.md) to run the current app.<br>
> **Cross-References:** Requirements baseline in [`01-requirements-and-audit.md`](./01-requirements-and-audit.md); verified 2026 API failure modes, freshness contract, and Google Maps ToS in [`02-apis-and-data.md`](./02-apis-and-data.md); decision model in [`03-architecture-and-decision-model.md`](./03-architecture-and-decision-model.md); E2E Playwright validation in [`05-testing-and-environments.md`](./05-testing-and-environments.md).

---

## 1. North Star, Confirmed Requirements & Legacy Contrast

**North Star:** *"Clean and simple is the best."* Walk-or-Wait is a fast, mobile-first browser decision tool that answers one practical question at the curb in under five seconds: **should I walk, wait for public transit, or drive right now?**

### 1.1 Confirmed Requirements vs. Open UX Decisions

| Classification | Specification |
|---|---|
| **Confirmed (Locked Baseline)** | Mobile-first browser web tool (**no native iOS/Android app**); responsive across common phone viewports (**360px–430px**, down to 320px safe) scaling cleanly to desktop (`1280px–1920px`). Compares **Walk**, **Public Transit** (future GTA coverage: TTC, GO Transit, VIVA), and **Drive**. Plain-language recommendations and trade-offs with zero math formulas or transit jargon. Supports **strictly two themes: Light and Dark** (WCAG AA+ contrast). **No 3rd "eye-protection" theme.** Zero visual clutter, no unnecessary chrome or settings menus. |
| **Recommended Sensible Defaults (Reversible)** | Guest-first (zero sign-in/account wall); persist only theme preference (and optional future saved places) in browser `localStorage`. Explicit tap-to-geolocate (`Use current location`) rather than a surprise GPS permission prompt on page load. Metric distances (`m`/`km`) and minutes in `America/Toronto` local time. Decision-first **map-free** layout in MVP (see Section 7). |
| **Open Decisions Requiring User Sign-Off** | Mirrors `01-requirements-and-audit.md` (`Q1`, `Q2`, `Q4`, `Q7`) and `02-apis-and-data.md`: (1) whether **Drive** always includes a default urban parking buffer or exposes a quick parking-time toggle; (2) whether **Drive** is shown by default on every check (~5,000 free Google Routes Pro checks/mo) or toggled on demand (~10,000 free Walk+Transit checks/mo); (3) whether optional Phase 2 map previews use a Google Maps deep link (`Open in Google Maps`) vs. embedded Google Maps. |

### 1.2 Why the Legacy 2019 UX Is Being Replaced (Verified Against Repo)

Inspection of the current repository (`client/src/App.js`, `client/src/pages/Main/index.js`, `client/src/components/Start/index.js`, `client/src/components/End/index.js`, `client/src/components/walkWaitBtn.js`) shows five concrete usability failures that the reimagined UX eliminates:

| Legacy 2019 Prototype Behavior | Reimagined Mobile-First UX |
|---|---|
| Unlabeled yellow target icon triggers GPS; missing geolocation fires browser `alert()`, and `geoError` only calls `console.log` (`Main/index.js:28–52`). | Explicit `Use current location` control beside full manual address/intersection search; GPS denial shows calm inline guidance without modal alerts. |
| Two coupled `<select id="">` dropdowns forcing users to know exact TTC route numbers and downstream stop names (`Start/index.js`, `End/index.js`). | Plain-language **From / To** combobox search accepting addresses, landmarks, intersections, or transit stations across TTC, GO, and VIVA. |
| No loading indicator between submit and response; full-screen yellow error button wipes form state (`Main/index.js:147–156`). | Deterministic layout-matched loading skeleton with inline status and `Cancel`; actionable error recovery preserves origin and destination inputs. |
| Giant single `<button>` result (`walkWaitBtn.js:13–28`) stating *"Based on our math, your feet are the best option"* or *"For various reasons... call a cab"* with zero side-by-side times or trade-offs. | Immediate top **Recommended** verdict card in plain English followed by scannable **Walk / Public transit / Drive** comparison rows with door-to-door totals, breakdowns, trade-offs, and expandable details. |
| Hardcoded dark-only `#212121` shell (`App.js:16`) with high-glare yellow CTA (`yellow accent-3`), unreadable in direct outdoor sunlight. | Purpose-derived **Light** (glare-resistant daytime) and **Dark** (low-light evening) token parity with verified WCAG AA/AAA contrast. |

---

## 2. Information Architecture & Single-Flow User Journey

### 2.1 Minimal Two-Zone Shell (Zero Unnecessary Chrome)

Walk-or-Wait has **one screen and one primary task**. There is no hamburger drawer, no bottom tab bar, no account menu, and no settings page:

1. **Compact Sticky Top Bar (`60px` height, safe-area aware):**
   - Left: Wayfinding mark + wordmark (`Walk or Wait`) + quiet context tag when in prototype/preview mode.
   - Right: Single **Theme Switch** button (`Dark` / `Light` with explicit Sun/Moon vector icon and `aria-pressed`).
2. **Centered Single-Column Decision Canvas (`max-width: 42.5rem` / `680px`):**
   - On `360px–430px` phones: full-bleed fluid column with `16px` horizontal gutters.
   - On `1280px–1920px` desktop: capped at `680px` and centered so outer gutters grow while reading measure and form ergonomics stay tight and focused.
   - Contains strictly three vertical regions:
     1. **Trip Search Block** (`From`, `To`, `Use current location`, `Swap`, `Compare options`).
     2. **Decision Output Region** (renders exactly one active state: `Idle`, `Loading`, `Result` / `Degraded`, or `Error`).
     3. **Quiet Footer** (prototype disclosure now; required Google Maps attribution + Terms/Privacy notice once live Google APIs connect per `02-apis-and-data.md` §1.1).

### 2.2 Single-Flow Commuter Journey (Target: <= 2 Taps to Decision)

```mermaid
flowchart TD
    A["1. Idle / Entry<br/>Origin pre-filled or tap GPS; prominent 'To' field"] --> B["2. Autocomplete & Confirmation<br/>Select place/station via touch or keyboard; optional Swap"]
    B --> C["3. Loading / Fetching ETAs<br/>Layout-matched skeleton + inline status + Cancel"]
    C -->|All feeds healthy| D["4. Clear Recommendation + Comparison<br/>Top Verdict Card + Walk / Transit / Drive rows"]
    C -->|Transit feed stale, subway gap, or Drive quota hit| E["5. Partial / Degraded Result<br/>Amber status banner + remaining live modes + Retry feed"]
    C -->|Routing timeout, offline, or total failure| F["6. Actionable Error State<br/>Plain cause + preserved trip + Try again / Edit trip"]
    E -->|Retry live feed| C
    F -->|Try again| C
    D -->|Refresh times or Edit trip| B
```

### 2.3 Plain-Language Copy Rules

- **Lead with the action and total door-to-door time:** e.g., `Walk: 15 min` or `Take GO Transit: 38 min`, never `Optimal mode = WALK (score 0.84)`.
- **Explain the trade-off in one concrete sentence:** e.g., *"Two 501 streetcars just passed together, leaving a 16 min gap. Walking gets you there 9 min sooner."*
- **State data confidence honestly:** Distinguish live vehicle tracking (`Live TTC`, `Updated 20s ago`) from timetable estimates (`Schedule only`) and degraded feeds (`Live TTC arrivals are delayed`).
- **Keep labels sentence case and calm:** Never use tracked uppercase eyebrows, exclamation marks in errors, or generic filler copy (*"Oops!"*, *"Based on our math"*).

---

## 3. Uber-Inspired Ergonomics Adapted to Walk-or-Wait

Uber's mobile entry flow succeeds because it removes setup friction when someone is standing on a sidewalk. Walk-or-Wait adapts those **ergonomic principles** without copying Uber's visual brand, map-first chrome, or commercial upsells:

| Principle | What We Adopt (Ergonomics) | How We Adapt / What We Reject (Walk-or-Wait Identity) |
|---|---|---|
| **Immediate focal entry** | Open directly into `"Where are you headed?"` with a generous `48px` destination input right in the top thumb-reach zone. | No onboarding carousel, promotional banner, or login gate before the input. |
| **Paired From/To trip well** | Origin and destination stacked inside one quiet tinted surface linked by a subtle vertical route rail (hollow origin dot -> solid destination mark) with 1-tap `Swap`. | No full-screen modal takeover just to type two fields; keep both fields directly editable inline with accessible combobox suggestions. |
| **Scannable mode comparison** | Compact mode rows with clear mode icon on left, bold tabular ETA + arrival clock time on right, and concise subtext. | **Neutral comparison, not ride-tier upsell:** Walk, Public Transit (TTC/GO/VIVA), and Drive receive equal structural dignity; the fastest/most reliable mode gets the single `Recommended` highlight regardless of mode. |
| **Progressive disclosure** | Default view shows only the verdict, total times, and 1-line trade-off so a commuter can decide in 3 seconds. | Step-by-step legs and feed confidence tuck cleanly inside native `<details>` (`Trip details`) instead of crowding the screen. |
| **Viewport discipline** | Minimal clutter on `360px–430px` mobile screens. | **Reject Uber's full-bleed map viewport and stark black-only palette:** use a map-free, high-legibility Light + Dark wayfinding canvas that works in bright noon glare and rainy evening commutes alike. |

---

## 4. Design System: Light & Dark Tokens & Typography

### 4.1 Strict Two-Theme Policy (Light + Dark Only)

- **Light theme (default daytime):** Uses glare-softened cool-slate off-white (`#f6fafc`, never harsh raw `#ffffff`) with deep slate ink (`#11181d`, **17.0:1** contrast) so outdoor transit commuters can read arrival times in direct sunlight.
- **Dark theme (low-light evening):** Re-derived by luminance recipe rather than CSS inversion—uses calm night-slate (`#10161a`, never pure `#000000` OLED smear) with soft light-slate ink (`#e8eef2`, **15.57:1** contrast), **no drop shadows** (elevation steps +4% lightness per surface level plus crisp `1px` hairlines), and slightly brighter, calmer accent luminance to prevent visual vibration at night.
- **Theme detection & persistence:** Respects OS `prefers-color-scheme` on first load via a pre-paint inline script (zero flash of wrong theme), and lets users explicitly switch between `Light` and `Dark` via `[data-mode="light"|"dark"]` persisted to `localStorage`.
- **Why NO 3rd "eye-protection" theme:** A third warm/sepia mode adds theme-testing surface area, risks amber warning contrast drift, and duplicates what OS-level Night Shift / True Tone / Adaptive Comfort already provide globally. Two rock-solid, mathematically verified themes keep the product simpler and more legible.

### 4.2 Color Tokens & Verified WCAG 2.1 Contrast Ratios

All tokens are declared in **100% sRGB in-gamut OKLCH** (anchor neutral hue `240°`, single restrained signal hue `160°` *Wayfinding Pine*, semantic warning hue `72°–84°`, semantic error hue `24°`). Every single pair was mathematically computed and verified against WCAG 2.1 AA (`>= 4.5:1` normal text, `>= 3.0:1` UI borders/focus rings):

| Semantic Token | Light Value (OKLCH / Hex) | Dark Value (OKLCH / Hex) | Role |
|---|---|---|---|
| `--color-paper` | `oklch(98.2% 0.005 240)` / `#f6fafc` | `oklch(19.5% 0.012 240)` / `#10161a` | Primary page canvas |
| `--color-paper-2` | `oklch(94.6% 0.008 240)` / `#e9eef2` | `oklch(23.8% 0.013 240)` / `#192024` | Tinted trip well, idle/impractical well, hover surface |
| `--color-paper-3` | `oklch(91.2% 0.010 240)` / `#dce3e8` | `oklch(27.8% 0.014 240)` / `#22292f` | Pressed / secondary hover well |
| `--color-ink` | `oklch(20.5% 0.014 240)` / `#11181d` | `oklch(94.5% 0.008 240)` / `#e8eef2` | Primary headings, body text, ETAs |
| `--color-ink-2` | `oklch(40.5% 0.015 240)` / `#424a50` | `oklch(81.5% 0.011 240)` / `#bcc4c9` | Subheadings, labels, trade-off lines |
| `--color-muted` | `oklch(49.5% 0.014 240)` / `#5b6369` | `oklch(71.5% 0.013 240)` / `#9ca4aa` | Placeholders, arrival clock times, footer |
| `--color-rule` | `oklch(86.0% 0.011 240)` / `#cbd2d8` | `oklch(36.5% 0.014 240)` / `#384045` | Section dividers & default card hairlines |
| `--color-field-border` | `oklch(55.5% 0.015 240)` / `#6b747b` | `oklch(58.5% 0.015 240)` / `#747d84` | Input & button edges (`>= 3:1` non-text contrast) |
| `--color-accent` | `oklch(46.5% 0.095 160)` / `#186947` | `oklch(75.5% 0.110 160)` / `#6bc597` | Primary CTA fill, recommended border/tag |
| `--color-accent-hover` | `oklch(40.5% 0.082 160)` / `#135639` | `oklch(81.0% 0.102 160)` / `#83d6aa` | Primary CTA hover fill |
| `--color-accent-ink` | `oklch(98.5% 0.005 160)` / `#f7fbf9` | `oklch(18.5% 0.028 160)` / `#07160e` | Text on `--color-accent` fill |
| `--color-accent-soft` | `oklch(94.2% 0.025 160)` / `#def1e6` | `oklch(29.5% 0.042 160)` / `#183325` | Verdict panel & recommended badge fill |
| `--color-accent-soft-ink` | `oklch(35.5% 0.072 160)` / `#0e472e` | `oklch(86.5% 0.085 160)` / `#a1e4c0` | Text on `--color-accent-soft` fill |
| `--color-focus` | `oklch(49.0% 0.100 160)` / `#1b714c` | `oklch(77.5% 0.118 160)` / `#6bcd9c` | Instant `2px` `:focus-visible` outline |
| `--color-warn-bg` / `-ink` / `-border` | `#fcefd5` / `#5e3b01` / `#9f6f2d` | `#382a13` / `#f7d28e` / `#c39852` | Degraded feed banner, bunched/schedule-only badge |
| `--color-error-bg` / `-ink` / `-border` | `#fbebe9` / `#892527` / `#b13a3a` | `#40211f` / `#fdc2bd` / `#e57570` | Validation errors & service failure panel |

#### Verified WCAG 2.1 Contrast Matrix (Computed)

| Foreground / Background Pair | Minimum | Light Ratio | Dark Ratio | Status |
|---|---|---:|---:|---|
| `--color-ink` on `--color-paper` | 4.5:1 | **17.00:1** | **15.57:1** | AAA Pass |
| `--color-ink` on `--color-paper-2` | 4.5:1 | **15.29:1** | **14.08:1** | AAA Pass |
| `--color-ink-2` on `--color-paper-2` | 4.5:1 | **7.69:1** | **9.32:1** | AAA Pass |
| `--color-muted` on `--color-paper-2` | 4.5:1 | **5.23:1** | **6.55:1** | AA+ Pass |
| `--color-accent-ink` on `--color-accent` | 4.5:1 | **6.37:1** | **8.88:1** | AA+/AAA Pass |
| `--color-accent-soft-ink` on `--color-accent-soft` | 4.5:1 | **9.12:1** | **9.36:1** | AAA Pass |
| `--color-field-border` on `--color-paper-2` | 3.0:1 | **4.05:1** | **3.95:1** | AA Pass |
| `--color-focus` on `--color-paper-2` | 3.0:1 | **5.09:1** | **8.52:1** | AA+ Pass |
| `--color-warn-ink` on `--color-warn-bg` | 4.5:1 | **8.74:1** | **9.66:1** | AAA Pass |
| `--color-warn-border` on `--color-warn-bg` | 3.0:1 | **3.83:1** | **5.25:1** | AA Pass |
| `--color-error-ink` on `--color-error-bg` | 4.5:1 | **7.67:1** | **9.31:1** | AAA Pass |
| `--color-error-border` on `--color-error-bg` | 3.0:1 | **5.15:1** | **4.87:1** | AA Pass |

### 4.3 Typography, Spacing & Motion Tokens

- **Font Stack:** `--font-sans: "IBM Plex Sans", "SF Pro Text", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;` (wayfinding-inspired neo-grotesk with zero network blocking fallback; `font-synthesis: none`).
- **Fixed App Type Scale (max 3 weights: `400`, `500`, `700`):**
  - `--text-2xl: 1.875rem` (`30px`, page heading `h1`, line-height `1.15`, `text-wrap: balance`)
  - `--text-xl: 1.5rem` (`24px`, verdict headline `h2`, `tabular-nums`)
  - `--text-lg: 1.1875rem` (`19px`, mode total ETAs, `tabular-nums`)
  - `--text-base: 1rem` (`16px`, body copy and **all `<input>` fields** — strictly `>= 16px` to prevent iOS Safari auto-zoom on focus)
  - `--text-sm: 0.9375rem` (`15px`, breakdowns and secondary buttons)
  - `--text-xs: 0.875rem` (`14px`, labels, badges, metadata, footer — never below `14px` for outdoor readability)
- **Spacing Scale:** `2px` (`3xs`), `4px` (`2xs`), `8px` (`xs`), `12px` (`sm`), `16px` (`md`), `24px` (`lg`), `40px` (`xl`), `64px` (`2xl`).
- **Surface Discipline:** Single containment layer everywhere (no card inside a card, no border + heavy drop shadow combined). Concentric radii (`16px` outer well/card -> `12px` inputs/buttons -> `8px` chips/icon tiles).
- **Motion:** Functional micro-transitions only (`120ms`–`220ms`, `cubic-bezier(0.22, 1, 0.36, 1)`) on `background-color`, `border-color`, `color`, `opacity`, and `transform`—never `transition: all`, never animating `width`/`height`/`top`/`left`, and full `@media (prefers-reduced-motion: reduce)` collapse.

---

## 5. Component & State Matrix (Aligned with GTA API Failure Modes)

### 5.1 Application State Matrix

| App State | Trigger | Visible Components & Behavior | Alignment with `02-apis-and-data.md` |
|---|---|---|---|
| **1. Idle / Search** | Initial load or cancelled search | Origin pre-ready (or empty) + focused Destination input + `Use current location` + `Swap` + `Compare options` + calm `Ready to compare` prompt. | Zero automatic upstream API calls on load (protects Google Routes free cap and Metrolinx key). |
| **2. Autocomplete & Confirmation** | Typing/focusing From or To | Accessible listbox (`role="listbox"`) renders up to 6 suggestions directly below field without shifting layout; supports touch, click, `ArrowDown`/`ArrowUp`/`Enter`/`Escape`; inline validation catches blank or identical From/To on submit. | Production debounces `>= 300ms`, min 3 chars, attaches Google `sessionToken` terminating in `Place Details Essentials` (`id,location,formattedAddress`). |
| **3. Loading / Fetching ETAs** | Submitting trip or refreshing | `Compare options` enters disabled loading state with inline spinner (constant height/width); results region (`aria-busy="true"`) shows exact-shape skeleton (verdict + 3 mode rows), status text, and `Cancel` button. | Parallel server-side fetches with per-source timeouts (`2.5s–3.0s`). |
| **4. Clear Result (Healthy)** | All upstream modes return `live` (or expected `scheduled`) | Top **Verdict Card** (`Recommended` tag, freshness note, headline, 1-sentence plain reason) + ordered **Walk / Public transit / Drive** comparison cards (total time, arrival clock, plain breakdown, trade-off, expandable `Trip details`) + `Refresh times` & `Edit trip`. | Consumes backend `freshness` contract (`status: "live"`, `observedAt`). Explicit `Refresh times` avoids prohibited Google Routes polling/caching. |
| **5. Partial / Degraded Data** | Transit feed stale (`>60–120s`), TTC subway feed flapping (`gtfsrt.ttc.ca/trips/subway` 0-entity snapshot past cache TTL), GO `429`/revoked, or Google `DRIVE` Pro cap reached | Renders amber **Status Banner** (icon + text, never color alone) naming *which* feed degraded and what fallback is shown, alongside `Retry live feed`. Unaffected modes (e.g., Walk + Drive) remain fully ranked; degraded mode carries amber `Schedule only` or `No live traffic` badge. | Directly handles TTC surface GTFS-RT lag, intermittent TTC subway countdown flapping (+ `gtfsrt.ttc.ca/alerts/subway`), GO 45–60s cache fallback, and Google `TRAFFIC_UNAWARE` downgrade (`02` §3.1). |
| **6. Actionable Error** | Complete routing timeout, network offline, or server `5xx` | Renders `role="alert"` error panel in `--color-error-bg` stating plainly what broke, confirming the user's trip inputs are still intact above, and providing `Try again` + `Edit trip` recovery buttons. | Replaces legacy full-screen yellow reload button; never displays HTTP 200 empty error JSON or crashes. |

### 5.2 Interactive Control Eight-State Contract

Every interactive control (`Compare options`, secondary buttons, scenario chips, text inputs, icon buttons) implements all eight states consistently in both Light and Dark themes:
1. **Default:** Calm resting contrast (`>= 3:1` borders, `>= 4.5:1` labels).
2. **Hover (`@media (hover: hover)` only):** Single clean surface/border contrast step—no sticky hover artifacts on touchscreens.
3. **Focus (`:focus-visible`):** Instant `2px solid var(--color-focus)` ring (`outline-offset: 2px`; inset `-3px` on inputs), never animated, `>= 5:1` contrast.
4. **Active:** `1px` tactile press (`translateY(1px)`) without shifting layout bounds.
5. **Disabled:** Three simultaneous channels (`opacity: 0.55`, `cursor: not-allowed`, native `disabled`); submit is disabled *only* while a request is in flight.
6. **Loading:** Inline spinner inside button label without width jump; region sets `aria-busy="true"`.
7. **Error:** `--color-error-border` + `aria-invalid="true"` + inline error text inside reserved `min-height: 1.4em` feedback line (zero layout shift) + focus moved to first invalid field.
8. **Success:** The decision comparison result itself updates live—zero celebratory toast spam.

---

## 6. Accessibility, Touch-Target & Mobile Ergonomics Rules

- **Touch Targets (`>= 44 × 44 CSS px`):** Every button, chip, input (`48px`–`50px`), disclosure `<summary>` (`44px`), skip link (`44px`), and expanded clear icon (`32px` visual + `-6px` pseudo-element hit expansion = `44px`) meets iOS/Android/WCAG 2.5.8 target minimums.
- **Zero Horizontal Overflow (`320px`–`1920px`):** `overflow-x: clip` on both `html` and `body` (preserving `position: sticky` on the top bar), zero `100vw` declarations, `minmax(0, 1fr)` grids, and concise non-wrapping button labels (`white-space: nowrap`).
- **Safe-Area & Notch Clearance:** `viewport-fit=cover` with `env(safe-area-inset-top)` on the sticky header and `env(safe-area-inset-bottom)` on `body`.
- **Keyboard & Screen Reader Semantics:**
  - Single sequential heading hierarchy (`h1` -> `h2` -> `h3`) and skip-to-content link.
  - Combobox ARIA (`role="combobox"`, `aria-expanded`, `aria-controls`, `aria-activedescendant`, `role="listbox"`, `role="option"`).
  - Polite announcements (`aria-live="polite"`) for loading/result transitions and assertive announcements (`role="alert"`) for blocking errors and validation failures.
  - Vector SVG icons only (zero emojis); decorative icons carry `aria-hidden="true"`, icon-only controls carry descriptive `aria-label`s.
  - Color is never the sole indicator: every recommended, degraded, or error state pairs color with an icon and explicit text badge (`Recommended`, `Schedule only`, `Long gap`).
- **Resilience Without JavaScript / With Reduced Motion:** Core form HTML renders visibly by default (zero JS-gated `opacity: 0` reveals) with an explicit `<noscript>` disclosure; `prefers-reduced-motion: reduce` disables spinner/skeleton animation durations and transitions cleanly.

---

## 7. Map vs. Non-Map Trade-Off on Mobile

| Approach | Mobile UX & Performance | Cost & Google Maps ToS (`02-apis-and-data.md`) | Verdict |
|---|---|---|---|
| **Option A: Map-First (Uber / Google Maps style)** | Consumes 45–60% of a `375×812` viewport before showing the answer; heavy WebGL/tile JS payload on cellular exits from subway stations; scroll-vs-pan gesture conflicts; dual light/dark map tile maintenance. | Adds `Dynamic Maps` ($7/1k past 10k loads). Cannot swap to Leaflet/OSM while using Google Routes/Places (prohibited by Sections `6.2`/`15.2`/`20.2`). | **Reject for MVP** |
| **Option B: Decision-First, Map-Free (Recommended MVP)** | Instant sub-second load on 4G; 100% of phone screen serves the decision (`Walk` vs `Transit` vs `Drive`); zero gesture conflicts; trivial outdoor readability and deterministic Playwright E2E tests. | **$0 map cost.** Explicitly **allowed** by Google Maps Service Specific Terms (Sections `6.1`, `15.1`, `20.1`) provided the footer shows Google Maps attribution + Terms/Privacy links when live Google APIs are enabled. | **Adopt for MVP** |
| **Option C: Hybrid — Decision-First + Deep Link / Optional Embed (Phase 2)** | Preserves zero-map speed on the decision screen while helping users who don't recognize a stop location via a quiet `"Open route in Maps"` deep link (or optional collapsed Google Maps Embed API preview). | Deep links (`https://www.google.com/maps/dir/...`) cost **$0** and have zero ToS conflict; Maps Embed API is unlimited free if ever needed later. | **Adopt deep link in MVP+; defer embedded map** |

---

## 8. Interactive Prototype Summary (`docs/research/ux-prototype.html`)

The temporary `ux-prototype.html` was a zero-build, single-file responsive prototype used to demonstrate the design above:

- **Honest Mock Labeling:** Clearly tagged `Prototype` in the top bar, labeled *"Simulated GTA trip data for design validation"* beneath the inputs, and accompanied by a plain-English footer noting all times and alerts are simulated.
- **Interactive Flows Demonstrated:**
  1. **Origin/Destination Combobox Search:** 12 GTA transit hubs and intersections with live filtering, keyboard navigation (`ArrowDown`/`ArrowUp`/`Enter`/`Escape`), clear buttons, `Use current location`, `Swap`, inline validation, and deterministic custom-trip comparison for any entered origin/destination.
  2. **Six One-Tap Sample Scenarios:** `Short TTC wait` (TTC 504 wins narrowly), `Bunched bus` (TTC 501 gap — Walk wins), `GO vs Drive` (Square One -> Union — GO Route 21 beats Gardiner traffic), `VIVA vs Drive` (Finch -> Richmond Hill — VIVA Blue wins), `Degraded TTC feed` (TTC Line 2 stale/schedule fallback with interactive `Retry live feed` recovery), and `Service error` (`role="alert"` timeout panel with working `Try again` recovery).
  3. **Light & Dark Theme Parity:** Live theme switch updating `[data-mode]`, `aria-pressed`, Sun/Moon icon visibility, and `localStorage` persistence.
- **Verification Readiness for `@test-strategist`:** Stable semantic roles (`combobox`, `listbox`, `alert`, `status`, `button`) plus clean `data-testid` attributes (`theme-toggle`, `origin-input`, `destination-input`, `compare-btn`, `results-region`, `verdict-panel`, `degraded-banner`, `retry-feed-btn`, `error-panel`, `retry-error-btn`, and `scenario-*`) and `data-state` (`idle`, `loading`, `result`, `degraded`, `error`) enable reliable Playwright E2E assertions across mobile and desktop viewports.
