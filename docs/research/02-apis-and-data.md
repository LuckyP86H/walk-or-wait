# External APIs & Transit Data Blueprint — Walk-or-Wait (GTA, 2026)

> **Verification Date:** 2026-12-31<br>
> **Scope:** Current external routing, place-search, and Greater Toronto Area (GTA) public transit APIs for Walk-or-Wait's mobile-first re-architecture (comparing **Walk** vs **Wait for Public Transit [TTC, GO Transit, YRT/VIVA]** vs **Drive**).<br>
> **Verification Method:** Official vendor/agency documentation plus multi-sample live read-only HTTP/protobuf probes of public transit endpoints (no credentials used or inspected).<br>
> **Cross-References:** Aligns with [`01-requirements-and-audit.md`](./01-requirements-and-audit.md), [`03-architecture-and-decision-model.md`](./03-architecture-and-decision-model.md), [`04-ux-mobile-first.md`](./04-ux-mobile-first.md), and [`05-testing-and-environments.md`](./05-testing-and-environments.md).

---

## Executive Summary

1. **Legacy `restbus.info` is dead** (DNS NXDOMAIN), and Open Toronto **retired** the legacy NextBus XML dataset. While `umoiq.com` still responds HTTP 200 today as an unsupported legacy feed, new development must use TTC's official, keyless **GTFS-Realtime (GTFS-RT)** endpoints (`gtfsrt.ttc.ca` and `bustime.ttc.ca/gtfsrt`).
2. **Google Maps Platform remains the cleanest single MVP backbone** for door-to-door **Walk + Drive (live traffic) + multi-agency GTA Transit** plus destination **Autocomplete**. Under Google's post-March 1, 2025 pricing model (isolated per-SKU monthly free caps replacing the old $200 pooled credit), **up to ~5,000 full 3-mode comparisons/month fit in $0/month**—*if* field masks and session tokens are enforced strictly (exact SKU-safe request templates in Section 3.4).
3. **Critical Google Maps ToS constraints directly shape UX & caching:**
   - **Map-free UI is explicitly allowed** (Routes, Places, and Geocoding Service Specific Terms all permit display *without* a Google Map, with Google Maps attribution + linked Terms/Privacy notices).
   - **Non-Google maps are strictly prohibited** alongside Google Routes/Places/Geocoding data (do **not** plot Google ETAs/destinations onto Leaflet/OSM or Mapbox).
   - **Caching Google route results/ETAs is prohibited** (only `place_id` forever and `lat`/`lng` for up to 30 days). By contrast, **TTC, GO Transit, and YRT/VIVA** open-data feeds are under permissive Open Government Licences and **should** be cached and coalesced server-side.
4. **Live wire telemetry caught four production gotchas docs don't mention:**
   - `bustime.ttc.ca/gtfsrt/*` returns **`Cache-Control: private`** (Cloudflare's default HTTP Cache API will refuse to cache it unless headers are rewritten or parsed output is stored in KV).
   - **Zero `gzip` compression and zero `ETag`/`Last-Modified`** across all 11 probed TTC/YRT GTFS-RT feeds (full 396–599 KB uncompressed trip payloads transfer on every upstream poll).
   - `bustime.ttc.ca/gtfsrt/tripupdates` (frequently misquoted online) returns an **HTML fallback page**, not protobuf—the real endpoint is `/gtfsrt/trips`.
   - Static GTFS ZIPs are **27.5–63.0 MB** (`SurfaceGTFS.zip` = 63.03 MB, `GO-GTFS.zip` = 36.01 MB, `opendata_ttc_schedules.zip` = 27.53 MB) and support `ETag`—**never unzip inside a 128 MB edge Worker**; pre-index via scheduled CI job into compact lookup JSON.
5. **TTC Subway real-time data exists—but actively flaps and omits Line 5:** `bustime.ttc.ca/gtfsrt` is strictly surface-only (buses & streetcars). TTC's newer unified portal added `gtfsrt.ttc.ca/trips/subway` in v3.4.1 (June 10, 2026), and multi-sample live probing confirmed it **intermittently flaps between ~83 live `trip_update` entities (covering Lines `1`, `2`, `4`, and `6`—omitting Line 5 Eglinton) and `0`-entity empty snapshots (102 B text / 15 B binary) within 3 seconds (~17% empty-flap rate)**. Never scrape undocumented `ntas.ttc.ca`; guard `/trips/subway` with an **Anti-Flap Last-Known-Good (LKG) Cache** that ignores 0-entity snapshots and degrades cleanly to scheduled ETAs + `gtfsrt.ttc.ca/alerts/subway`.

---

## 1. Source-by-Source Evaluation (Verified Facts)

### 1.1 Google Maps Platform (Routes API, Places API New, Geocoding)

- **Official Docs & Terms:**
  - Routes API overview & transit guide: https://developers.google.com/maps/documentation/routes and https://developers.google.com/maps/documentation/routes/transit-route
  - Routes usage, limits & SKUs: https://developers.google.com/maps/documentation/routes/usage-and-billing
  - Routes policies & attribution: https://developers.google.com/maps/documentation/routes/policies
  - Core Services Pricing List: https://developers.google.com/maps/billing-and-pricing/pricing
  - Service Specific Terms: https://cloud.google.com/maps-platform/terms/maps-service-terms
- **GTA Coverage & Real-Time Fidelity:**
  - Full GTA coverage for `WALK`, `DRIVE` (with live traffic via `TRAFFIC_AWARE` or `TRAFFIC_AWARE_OPTIMAL`), and `TRANSIT` (integrates TTC, GO Transit/UP Express, YRT/VIVA, MiWay, Brampton Transit, DRT, Oakville, Burlington via agency GTFS/GTFS-RT feeds).
  - `TRANSIT` returns step-level `transitDetails` (stop names/locations, departure/arrival times, headsigns, transit line & agency metadata, walking access/egress legs), and supports `transitPreferences` (allowed modes, `LESS_WALKING`, `FEWER_TRANSFERS`). Does **not** support intermediate waypoints in `TRANSIT` mode.
- **Post-March 2025 / 2026 Pricing & Free Usage Caps (Verified from Core Services Pricing List):**
  - The legacy pooled **$200/month credit was retired on March 1, 2025**. Each Core Services SKU now carries its own **isolated monthly free cap** (unused calls cannot pool across SKUs):

| SKU (Official Name) | Tier | Monthly Free Cap | Paid Band 1 (per 1,000) | Walk-or-Wait Usage & Cost Traps |
|---|---|---:|---:|---|
| `Routes: Compute Routes Essentials` (`9EFF-679A-9B16`) | Essentials | 10,000 | $5.00 | `WALK`, `TRANSIT`, or `DRIVE` *without* live traffic (≤10 waypoints). |
| `Routes: Compute Routes Pro` (`02F7-1B55-DC90`) | Pro | 5,000 | $10.00 | Triggered by `TRAFFIC_AWARE` / `TRAFFIC_AWARE_OPTIMAL` (needed for live GTA driving ETAs). |
| `Routes: Compute Routes Enterprise` (`6EBD-08E5-319A`) | Enterprise | 1,000 | $15.00 | Two-wheeler, toll/eco/large-vehicle routing — **avoid triggering**. |
| `Routes: Compute Route Matrix Essentials` / `Pro` | Essentials / Pro | 10,000 / 5,000 | $5.00 / $10.00 | Billed **per element** (`origins × destinations`); `TRANSIT` & `TRAFFIC_AWARE_OPTIMAL` capped at 100 elements/req. |
| `Autocomplete Requests` (`4EF4-B17C-B31A`) | Essentials | 10,000 | $2.83 | Per-keystroke requests **not** concluded by a session-token Place Details call. |
| `Autocomplete Session Usage` (`EEA3-417B-DBA1`) | Essentials | **Unlimited** | $0.00 | **Use session tokens!** Bundles keystrokes into the terminating Place Details call. |
| `Places API Place Details Essentials` (`6E05-E1C3-8D85`) | Essentials | 10,000 | $5.00 | Request **only** `id,location,formattedAddress` (`X-Goog-FieldMask`). |
| `Places API Place Details Pro` (`4ED6-464A-2AFC`) | Pro | 5,000 | $17.00 | **Trap:** requesting `displayName` bumps the entire call from $5/1k to $17/1k (halving free cap). |
| `Geocoding` (`BAC8-4E68-E261`) | Essentials | 10,000 | $5.00 | Reverse-geocoding GPS coordinates to a readable label (optional; fallback if user skips autocomplete). |
| `Dynamic Maps` (`FAF4-3B2D-51B2`) | Essentials | 10,000 loads | $7.00 | **Not needed** if Walk-or-Wait stays map-free (Maps Embed API is unlimited free if an optional static-like embed is ever desired). |

- **Rate Limits:** `Compute Routes`: **3,000 QPM**; `Compute Route Matrix`: **3,000 EPM** (far above solo-project demand).
- **Terms of Service & Caching Constraints (Verbatim-Verified from Service Specific Terms):**
  - **Display without a Google Map — ALLOWED:** Sections `20.1` (Routes API), `15.1` (Places API), and `6.1` (Geocoding API) explicitly permit displaying content *without* a corresponding Google Map.
  - **Required Attribution & Legal Notices:** Per Routes API Policies, when not shown on a Google Map, display the official **Google Maps logo** (16–19dp height, minimum clear space 10dp left/right/top & 5dp bottom, unmodified, accessible `Google Maps` alt text) or exact single-line text `Google Maps` when space-constrained, and publish app Terms of Use + Privacy Policy referencing Google's ToS and Privacy Policy.
  - **Non-Google Maps — PROHIBITED:** Sections `20.2` (Routes), `15.2` (Places), and `6.2` (Geocoding) prohibit using content from these APIs *in conjunction with a non-Google map* (e.g., Leaflet/OSM, Mapbox GL). *(Exception: Section `16.1` permits **Places UI Kit** with non-Google maps, though Routes API data still cannot be plotted on one.)*
  - **Caching — STRICTLY RESTRICTED (Section 3.2.3 + Service Specific Terms):**
    - **Prohibited:** Caching route durations, ETAs, polylines, transit steps, or place names/addresses across users or persistently.
    - **Allowed:** `place_id` may be cached **indefinitely** (Section 3); `lat`/`lng` from Routes/Places/Geocoding may be cached for up to **30 consecutive calendar days** and must then be deleted (`20.3`, `15.3`, `6.3.1`). Geocoding `lat`/`lng`/`formatted_address` may be cached indefinitely *only* isolated per single End User and never to replace API calls (`6.3.2`).

---

### 1.2 GO Transit / Metrolinx Open Data API

- **Official Sources:**
  - API Help & Specification: https://api.openmetrolinx.com/OpenDataAPI/Help/Index/en *(verified HTTP 200 on `GET`; note `HEAD` returns `404`)*
  - Open Data Portal & Registration: https://www.metrolinx.com/en/about-us/open-data (links to `https://api.openmetrolinx.com/OpenDataAPI/` for free Access Key registration)
  - Static GTFS (verified live HTTP 200 `application/zip`, **36.01 MB**, `ETag` supported): `https://assets.metrolinx.com/raw/upload/Documents/Metrolinx/Open%20Data/GO-GTFS.zip` (plus UP Express GTFS and GO Rail Parking & Utilization datasets on the portal)
- **License & Auth:**
  - Licensed under **Open Government Licence – Ontario – Metrolinx** (free commercial/non-commercial reuse, caching, and redistribution permitted).
  - Requires a free registered **Access Key** passed with every API call. Keys **do not expire**.
- **Verified Live Endpoints (XML, JSON, and Protobuf for GTFS-RT):**
  - **Stop Predictions:** `GET api/V1/Stop/NextService/{StopCode}`, `Stop/Details/{StopCode}`, `Stop/Destinations/{StopCode}/{FromTime}/{ToTime}`, `Stop/All`
  - **Service at a Glance (Live Fleet):** `GET api/V1/ServiceataGlance/Buses/All`, `Trains/All`, `UPX/All`
  - **Service Updates & Cancellations:** `GET api/V1/ServiceUpdate/ServiceAlert/All`, `UnionDepartures/All`, `Exceptions/Train`, `Exceptions/Bus`, `Exceptions/All`, `ServiceGuarantee/{TripNumber}/{OperationalDay}`
  - **GTFS-RT Feeds (GO & UP Express):** `GET api/V1/Gtfs/Feed/{Alerts|TripUpdates|VehiclePosition}` and `GET api/V1/UP/Gtfs/Feed/{Alerts|TripUpdates|VehiclePosition}` (supports `.xml`, `.json`, `.proto`)
  - **Fleet Occupancy & Consist:** `GET api/V1/Fleet/Occupancy/GtfsRT/Feed/{Alerts|TripUpdates|VehiclePosition}`, `Fleet/Consist/All`
  - **Schedules & Fares:** `GET api/V1/Schedule/Journey/{Date}/{FromStopCode}/{ToStopCode}/{StartTime}/{MaxJourney}`, `Fares/{FromStopCode}/{ToStopCode}`
- **Coverage:** All 7 GO Rail lines, GO Bus network across the GTHA, and UP Express (plus Union Station platform departures and train/bus cancellation exceptions).
- **Rate Limits & Reliability Risk (Critical Finding):**
  - Metrolinx does **not** publish a numeric QPS/QPM ceiling. Instead, official help docs explicitly warn: *"The Key does not change or expire; however, it may get disabled if extensive API calls are detected. This is done by removing the capabilities manually associated with the key. The required capabilities need to be assigned back to the key manually to enable the key again."*
  - **Operational implication:** Never expose the key to clients or poll per user request. Poll centrally server-side (45–60s TTL for `Gtfs/Feed/TripUpdates` or cached `Stop/NextService` with single-flight coalescing) so total request volume stays low and flat regardless of user traffic.

---

### 1.3 TTC Real-Time Next-Vehicle Arrival & GTFS-RT APIs

- **Legacy Status (Verified Live on 2026-12-31):**
  - **`restbus.info` (used by legacy `walk-or-wait`):** **Dead** (`Could not resolve host: restbus.info`).
  - **Legacy NextBus/UmoIQ XML (`ttc-real-time-next-vehicle-arrival-nvas` on Open Toronto):** Officially **retired** (`retired=True`, last refreshed 2023-10-03). Although `https://retro.umoiq.com/service/publicXMLFeed?command=vehicleLocations&a=ttc` and `webservices.umoiq.com` still returned HTTP 200 live TTC XML during our 2026-12-31 probe, it is an **unsupported legacy feed**—do **not** build the new app on it.
- **Official Active TTC Real-Time Sources (Keyless, Open Government Licence – Toronto):**

  **A. TTC BusTime NVAS GTFS-RT (`bustime.ttc.ca`)**
  - Open Toronto Dataset: https://open.toronto.ca/dataset/ttc-bustime-real-time-next-vehicle-arrival-nvas/
  - Companion Static GTFS (required for ID mapping): `SurfaceGTFS.zip` (**63.03 MB**, `ETag` supported) at https://open.toronto.ca/dataset/surface-routes-and-schedules-for-bustime/ *(refreshed quarterly; last refreshed 2026-12-30)*
  - Verified Live Endpoints (2026-12-31, zero auth required):
    - `https://bustime.ttc.ca/gtfsrt/vehicles` → `200 application/x-google-protobuf` (~99.5 KB, **1,413 live entities across 167 routes**)
    - `https://bustime.ttc.ca/gtfsrt/trips` → `200 application/x-google-protobuf` (~595.6 KB, **1,800 live entities across 167 routes**)
    - `https://bustime.ttc.ca/gtfsrt/alerts` → `200 application/x-google-protobuf` (~4.0 KB, surface alerts)
    - **Endpoint Trap Verified Live:** `https://bustime.ttc.ca/gtfsrt/tripupdates` (often misquoted online) returns `200 text/html` (web page), **not** protobuf. Always use `/gtfsrt/trips`.
    - **Cache Header Trap Verified Live:** All `bustime.ttc.ca/gtfsrt/*` responses emit `Cache-Control: private`, preventing standard proxy/CDN caches from caching them unless headers are stripped/rewritten server-side.
  - **Coverage Proof:** Decoded live protobuf route IDs run from `'7'` to `'996'`—**strictly surface buses and streetcars** (matches Open Toronto note: *"for surface vehicles (Buses and Streetcars) only"*). Zero subway or LRT vehicles appear here.

  **B. TTC Unified GTFS-RT Portal (`gtfsrt.ttc.ca`, v3.4.5 as of Oct 2, 2026)**
  - Open Toronto Dataset: https://open.toronto.ca/dataset/ttc-gtfs-realtime-gtfs-rt/
  - Portal & Changelog: https://gtfsrt.ttc.ca and https://gtfsrt.ttc.ca/release-notes
  - Companion Static GTFS (all modes including subway): `opendata_ttc_schedules.zip` (**27.53 MB**, `ETag` supported) at https://open.toronto.ca/dataset/ttc-routes-and-schedules/ *(refreshed monthly; last refreshed 2026-12-29)*
  - Verified Live Endpoints (all keyless; support `?format=binary` protobuf or `?format=text` textproto/JSON):
    - **Service Alerts:** `/alerts/{all|subway|bus|streetcar|accessibility|stops}?format=binary` (live `/alerts/all` = ~22.6 KB; covers delays, closures, Ontario Line detours, inactive winter stops, elevator outages; reduced speed zones excluded from subway feed since v3.2.0).
    - **Surface Trip Updates & Detours:** `/trips/update` (~598.5 KB), `/trips/modified_update`, `/trips/detour` (~282.9 KB, GTFS-RT `TripModifications` — added Nov 2025, v2.7.0/v2.8.0).
    - **Surface Vehicle Positions:** `/vehicles/position` (~99.5 KB, byte-identical to `bustime.ttc.ca/gtfsrt/vehicles`, added Jan 6, 2026, v3.0.0 — surface routes only; **includes `occupancy_status`** such as `EMPTY`/`FULL`).
    - **Subway Trip Updates (`/trips/subway`, added June 10, 2026, v3.4.1) — CRITICAL LIVE FLAPPING FINDING:**
      - Across 6 consecutive live probes spaced 3 seconds apart (`ts=1798741227` to `1798741242`), `/trips/subway?format=text` **intermittently flapped between 83 populated live `trip_update` entities (~86.2 KB textproto) and `0`-entity empty snapshots (102 B text / 15 B binary) within 3 seconds** (5 populated, 1 empty — ~17% instantaneous flap rate; also reproduced independently during verification within an 8-second window).
      - When populated, entities use IDs like `subway-194406367|South`, include `stop_id`, `stop_sequence`, Unix `arrival.time`, and `vehicle.id`, and cover **`route_id: ['1', '2', '4', '6']`** (Line 1 Yonge-University, Line 2 Bloor-Danforth, Line 4 Sheppard, and Line 6 Finch West LRT).
      - **Line 5 Eglinton (`route_id: '5'`) was absent** from populated `/trips/subway` snapshots.
- **Auth, Rate Limits & Update Cadence:**
  - **No API key required.** No published numeric rate limit, but municipal servers may IP-throttle aggressive polling. Standard polite cadence: poll every **15–30 seconds** server-side and serve all users from cache.
- **Safe Subway & LRT Handling:**
  - Never scrape TTC's undocumented internal `ntas.ttc.ca`.
  - In Phase 1 (MVP), rely on Google Routes `TRANSIT` + `gtfsrt.ttc.ca/alerts/subway`.
  - In Phase 2, ingest `gtfsrt.ttc.ca/trips/subway?format=binary` strictly behind an **Anti-Flap Last-Known-Good (LKG) Cache** that **ignores 0-entity snapshots** (retaining the last valid snapshot up to TTL before falling back to scheduled ETAs + `alerts/subway`), and treat Line 5 as scheduled+alerts until live `route_id: '5'` entities are confirmed stable.

---

### 1.4 VIVA / York Region Transit (YRT) Open Data

- **Official Portal & License:**
  - Portal: https://www.yrt.ca/about-yrt/open-data/ *(old `/en/about-us/open-data.aspx` redirects here)*
  - License: **YRT Open Data Licence Agreement** — worldwide, royalty-free, perpetual, non-exclusive; commercial use, adaptation, and caching allowed; credit encouraged (`"Contains public transit Information..."`) but not mandatory.
- **Live GTFS-RT Endpoints (Verified Live over HTTPS on 2026-12-31, Keyless):**
  - `https://rtu.york.ca/gtfsrealtime/VehiclePositions` → `200 application/x-google-protobuf` (~14.4 KB, **170 live vehicles across 43 routes**)
  - `https://rtu.york.ca/gtfsrealtime/TripUpdates` → `200 application/x-google-protobuf` (~396.1 KB, **329 live trips across 44 routes**)
  - `https://rtu.york.ca/gtfsrealtime/ServiceAlerts` → `200 application/x-google-protobuf` (15 bytes when 0 active alerts)
  - *(Legacy `http://rtu.york.ca/...` automatically redirects to `https://` — always call `https://` directly from the backend.)*
- **VIVA Rapidway Coverage (Empirically Verified):**
  - Decoded live route IDs include **`601`, `603`, `605`, `607`, `60102`, `60301`** alongside local YRT routes (`1`–`522`), confirming active real-time tracking for **VIVA rapidways** (Blue, Purple, Orange, Yellow) in the same feed.
- **Static GTFS Access Friction (Gap):**
  - Legacy direct download `https://www.yrt.ca/google/google_transit.zip` returns **HTTP 404**.
  - YRT's Open Data page requires submitting an online agreement form (`https://forms.yrt.ca/YRT-GTFS-Data`) to obtain static GTFS ZIP updates (published roughly quarterly per board period). This adds manual refresh maintenance if doing standalone YRT routing without Google Routes.
- **Rate Limits:** Keyless, no published numeric cap; poll server-side every **20–30 seconds** (alerts every 1–2 min) to avoid `429`/`5xx` throttling.

---

### 1.5 Concrete Low-Cost / Open Alternatives (If Google ToS or Cost Creates Friction)

Only two alternatives are concretely relevant to Walk-or-Wait's 3-mode comparison:

1. **HERE Technologies (Routing API + Public Transit API + Geocoding/Autosuggest)**
   - **Official Docs & Pricing:** https://www.here.com/get-started/pricing and https://www.here.com/platform/routing
   - **Why relevant:** Unlike Mapbox, HERE natively supports **intermodal Public Transit** (ingesting TTC, GO, and YRT feeds) alongside walking and traffic-aware driving.
   - **Pricing (Self-Serve Base Plan):** **5,000 free transactions/month** for Public Transit / advanced routing (30,000 free/mo for standard routing), then ~$1.50/1k (standard) to **~$2.33–$2.50/1k (Public Transit)** — roughly **2×–4× cheaper than Google** once past free tiers, though still requires a credit card and forbids permanent route hoarding.
   - **Verdict:** Best commercial drop-in fallback if Walk-or-Wait outgrows Google's 5,000/mo free tier and wants lower per-call transit+driving costs without hosting routing engines.

2. **OpenTripPlanner 2 (OTP2) + Valhalla/OSRM (Self-Hosted Open Source)**
   - **Official Docs:** https://www.opentripplanner.org/
   - **Why relevant:** Zero per-request API cost, full control over caching, and complete freedom to render on **OpenStreetMap / MapLibre / Leaflet** without Google ToS restrictions. OTP2 natively ingests TTC, GO Transit, and YRT GTFS + GTFS-RT feeds for multimodal walk+transit routing.
   - **Hard Trade-offs:** Requires hosting memory-hungry graphs (typically **~$100–$300+/month** on VPS/cloud for regional GTHA OSM + multi-agency GTFS graphs plus quarterly GTFS/OSM rebuild pipelines) AND **has no live road traffic** for GTA driving ETAs (driving times would be free-flow only unless paired with a paid traffic API like Mapbox/HERE).
   - **Verdict:** Overkill and **more expensive** than Google Maps free tier for a solo project (<5k–10k checks/month). Only revisit if monthly volume exceeds ~15k–20k comparisons/month or an interactive open-source map becomes a strict product requirement.

*(Why **Mapbox Directions** — https://docs.mapbox.com/api/navigation/directions/ and https://www.mapbox.com/pricing — is omitted as a primary backbone: Despite a generous 100,000 free requests/month and ~$2/1k paid pricing for walk + live-traffic driving, **Mapbox Directions has zero native public transit routing**, forcing you to pair it with OTP2 or another transit engine anyway.)*

---

### 1.6 Live Wire Telemetry & Static GTFS Budgets (Measured 2026-12-31)

Empirically measured with `Accept-Encoding: gzip` on live public endpoints—directly informs Worker CPU/memory limits in [`03-architecture-and-decision-model.md`](./03-architecture-and-decision-model.md):

| Endpoint / Artifact | HTTP | Observed Latency | Gzip? | Wire Size | Cache Headers (`CC` / `ETag`) | Edge Worker / Architecture Implication |
|---|---:|---:|---|---:|---|---|
| `gtfsrt.ttc.ca/alerts/all?format=binary` | 200 | 111 ms | No | **22.6 KB** | None / None | Safe on Cloudflare Workers Free (<10 ms CPU). Ship in MVP! |
| `gtfsrt.ttc.ca/alerts/subway?format=binary` | 200 | 64 ms | No | **15 B** (0 alerts) | None / None | Instant; safe on hot path with 60s server cache. |
| `gtfsrt.ttc.ca/trips/subway?format=text` | 200 | 63–252 ms | No | **86.2 KB** (83 ent) / **102 B** (0 ent flap!) | None / None | **Flaps to 0 entities (~17% observed).** Mandatory Anti-Flap LKG cache guard! |
| `gtfsrt.ttc.ca/vehicles/position?format=binary` | 200 | 110 ms | No | **99.5 KB** | None / None | Byte-identical to `bustime` vehicles; includes `occupancy_status`. |
| `gtfsrt.ttc.ca/trips/detour?format=binary` | 200 | 147 ms | No | **282.9 KB** | None / None | Moderate protobuf; parse in background poller or Workers Paid. |
| `gtfsrt.ttc.ca/trips/update?format=binary` | 200 | 207 ms | No | **598.5 KB** | None / None | Heavy protobuf — **do NOT decode on Workers Free hot path**; pre-parse in Cron/Paid Worker -> KV! |
| `bustime.ttc.ca/gtfsrt/vehicles` | 200 | 157 ms | No | **99.5 KB** | **`private`** / None | `Cache-Control: private` blocks default CDN cache; override header or store in KV. |
| `bustime.ttc.ca/gtfsrt/trips` | 200 | 122 ms | No | **595.6 KB** | **`private`** / None | Heavy + `Cache-Control: private`; parse via background poller -> KV. |
| `rtu.york.ca/gtfsrealtime/VehiclePositions` | 200 | 68 ms | No | **14.4 KB** | None / None | Tiny & fast; covers VIVA (`601`–`607`) + local YRT. |
| `rtu.york.ca/gtfsrealtime/TripUpdates` | 200 | 206 ms | No | **396.1 KB** | None / None | Heavy protobuf; background poller -> KV in Phase 3. |
| `TTC SurfaceGTFS.zip` (static) | 200 | 201 ms (HEAD) | ZIP | **63.03 MB** | `ETag` + `LM` | **Exceeds Workers 25 MiB asset cap!** Pre-index via CI `If-None-Match` job. |
| `TTC opendata_ttc_schedules.zip` (static) | 200 | 236 ms (HEAD) | ZIP | **27.53 MB** | `ETag` + `LM` | Exceeds 25 MiB asset cap; pre-index via CI into <1 MB stop/route index. |
| `Metrolinx GO-GTFS.zip` (static) | 200 | 92 ms (HEAD) | ZIP | **36.01 MB** | `ETag` + `LM` | Exceeds 25 MiB asset cap; pre-index via CI using `ETag` check. |

---

## 2. API & Data Source Comparison Matrix

| Source | Availability (2026-12-31) | GTA Coverage (Walk / Drive / Transit) | Real-Time Fidelity | Auth / Credentials | Rate Limits | Free Tier / Est. Cost | Terms & Caching Constraints | Fit for Walk-or-Wait |
|---|---|---|---|---|---|---|---|---|
| **Google Maps Routes + Places (New)** | Live, GA | **All 3:** Walk, Drive (live traffic), Transit (TTC, GO, YRT/VIVA, regional) | High for drive traffic & scheduled/RT transit; lacks raw vehicle bunching/occupancy | API Key (server-side; billing account required) | 3,000 QPM (Routes); 3,000 EPM (Matrix; 100 max for Transit) | **Free up to ~5,000 full 3-mode checks/mo** (10k Essentials / 5k Pro free/mo; ~$100/mo at 10k checks) | **No Google Map required** (attribution + legal links required). **No non-Google maps.** **No route/ETA caching** (`place_id` forever; `lat`/`lng` 30d). | **Best MVP backbone** (fastest to ship all 3 modes + destination search at $0/mo). |
| **TTC GTFS-RT (`gtfsrt.ttc.ca` & `bustime.ttc.ca`)** | Live, Official (v3.4.5 Oct 2026) | **Transit only:** Buses & streetcars live; subway alerts live; `/trips/subway` covers Lines `1,2,4,6` (flaps; no Line 5) | **Very High** for surface GPS/ETAs/detours/occupancy; **Flaky** for `/trips/subway` (~17% 0-entity flap rate) | **None (Keyless)** | Undocumented soft IP throttling (poll 15–30s server-side) | **$0** (Open Government Licence – Toronto) | Permissive caching & redistribution allowed. Watch `Cache-Control: private` on `bustime.ttc.ca` & 0-entity flaps on `/trips/subway`. | **MVP alerts (`~22 KB`) + Phase 2 surface bunching & LKG-guarded subway.** |
| **GO Transit / Metrolinx Open Data API** | Live, Official (`GET` 200) | **Transit only:** GO Train, GO Bus, UP Express | **Very High:** live train/bus GPS, stop `NextService`, Union platforms, cancellations, occupancy | Free registered **Access Key** (server-side) | **No numeric cap**, but key capabilities **manually revoked** on "extensive calls" | **$0** (Open Government Licence – Ontario – Metrolinx) | Permissive caching & reuse allowed; static `GO-GTFS.zip` (36 MB) freely downloadable with `ETag`. | **High value (Phase 2)** for GO cancellations, track/platform & bus delays; must cache aggressively. |
| **YRT / VIVA GTFS-RT (`rtu.york.ca`)** | Live over HTTPS | **Transit only:** YRT buses + VIVA rapidways (`601`–`607`) | **High:** live GPS + trip updates; sparse alerts | **None (Keyless)** for GTFS-RT; web form for static GTFS ZIP | Undocumented soft throttling (poll 20–30s server-side) | **$0** (YRT Open Data Licence) | Permissive caching & commercial reuse; static GTFS requires manual form request (`google_transit.zip` 404s). | **Medium-High (Phase 3)** once expanding beyond TTC/GO into York Region / VIVA corridors. |
| **HERE Routing + Public Transit** | Live, Commercial | **All 3:** Walk, Drive (traffic), Transit (TTC/GO/YRT) | High (ingests GTFS-RT + HERE traffic) | API Key + credit card (Base Plan) | Per-plan QPS caps | 5,000 free Public Transit/mo; ~$1.50–$2.50/1k paid | Temporary operational caching only; no route hoarding. | **Best commercial fallback** if Google cost/ToS becomes a bottleneck past ~8k checks/mo. |
| **OTP2 + Valhalla/OSRM (Self-Hosted)** | OSS (DIY) | Walk + Transit (via GTFS/RT); Drive **without live traffic** | High for transit (uses direct GTFS-RT); **No live road traffic** | None (own infra) | Bound only by own RAM/CPU | **$100–$300+/mo** hosting + ops maintenance | Full caching & OSM/MapLibre freedom (OSM ODbL + agency Open Data licences). | **Defer / Reject for solo MVP** (higher cost & ops burden than Google free tier; lacks traffic). |

### 2.1 Multi-Scenario Monthly Cost & Break-Even Calculator

Assumes 1 comparison = 1 Autocomplete session (using session tokens) + 1 Place Details Essentials (`id,location,formattedAddress`) + `WALK` + `TRANSIT` + `DRIVE` (`TRAFFIC_AWARE`). For "Google Drive-Opt-In", assumes 30% of comparisons request live-traffic Drive.

| Monthly Comparisons | Usage Profile | Google Full 3-Mode (Session Tokens + Essentials Mask) | Google Drive-Opt-In (30% Live Drive) | HERE Base Plan (Walk + Drive + Transit) | Hybrid OTP2 VPS ($150/mo) + Mapbox Drive Traffic |
|---:|---|---:|---:|---:|---:|
| **300 / mo** | Solo author / friends | **$0** | **$0** | **$0** | ~$150 |
| **2,500 / mo** | Early GTA beta (~83/day) | **$0** | **$0** | **$0** | ~$150 |
| **5,000 / mo** | Free-cap ceiling (~167/day) | **$0** *(hits Pro 5k & Ess 10k caps)* | **$0** | **$0** | ~$150 |
| **10,000 / mo** | Moderate traction (~333/day) | **~$100 / mo** (`5k×$10` Pro + `10k×$5` Ess) | **~$50 / mo** (`0` Pro + `10k×$5` Ess) | **~$12.50 / mo** (`5k×$2.50` Transit; Walk/Drive inside 30k free) | ~$150 |
| **25,000 / mo** | Active commuter app (~833/day) | **~$475 / mo** *(+Place Details overage `$75`)* | **~$287 / mo** | **~$110 / mo** *(incl. Geocoding/Autosuggest)* | **~$150 / mo** *(Mapbox Drive <100k free!)* |
| **50,000 / mo** | High regional adoption | **~$1,050 / mo** | **~$625 / mo** | **~$260 / mo** | **~$175–$250 / mo** *(VPS + Mapbox/Search)* |

**Strategic Break-Even Rule:** Stay on **Google Maps Platform** from **0 → 5,000 comparisons/month ($0/mo)** (or up to ~8,000/mo with Drive-opt-in). If monthly volume approaches **~10,000 comparisons/month**, switch the routing adapter behind `RoutingProvider` to **HERE** (~$12.50/mo vs $100/mo). Only consider self-hosting **OTP2** above **~25,000+ comparisons/month** or if an interactive non-Google map becomes mandatory.

---

## 3. Degraded-Mode, Resilience & Wire Contract Specification

Walk-or-Wait's core promise is a **fast, trustworthy commuter decision in <2 seconds** even when municipal transit feeds flap or commercial quotas tighten. Every external call sits behind our server-side API proxy with strict `AbortSignal.timeout` deadlines, `Promise.allSettled` parallel fan-out, explicit `Result` types, and honest UI freshness badges.

### 3.1 Per-Source Failure Modes & Fallbacks

| Failure Scenario | Timeout / Detection | Server Fallback Behavior | User-Facing UI State (Aligns with UX Spec) |
|---|---|---|---|
| **TTC Surface GTFS-RT slow/down (`5xx`, timeout >2.5s) or `header.timestamp` >120s old** | `AbortSignal.timeout(2500)`; inspect protobuf `header.timestamp` | Serve Last-Known-Good (LKG) snapshot if `<5 min` old (tagged `stale`); if `>5 min` or unavailable, fall back to Google Routes `TRANSIT` / static schedule. | Show Transit ETA with amber badge: **`Scheduled (live TTC delayed)`** or **`Updated Xm ago`**. Never silently claim "Live". |
| **TTC Subway `/trips/subway` flaps to 0 entities (or Line 5 absent)** | `entities.length === 0` (15 B binary / 102 B text) on refresh | **Reject & ignore 0-entity snapshot!** Retain prior valid snapshot up to TTL (`90s`); if expired or route is Line 5, degrade cleanly to Google Routes `TRANSIT` / scheduled + `gtfsrt.ttc.ca/alerts/subway`. | If LKG valid: **`Live`**; if expired/Line 5: **`Scheduled`** + red **`Service Alert`** banner if active subway disruption matches line/stations. Never emit false "no trains". |
| **GO Transit API slow, `403/429`, or key capability revoked** | Timeout `3000 ms`; `401/403/429` opens 15-min circuit breaker + ops alert | Serve cached `NextService`/`TripUpdates` up to 5 min; then fall back to Google Routes `TRANSIT` / `GO-GTFS.zip` schedule. | Badge **`GO live unavailable — showing scheduled times`**; keep Walk & Drive intact. |
| **YRT/VIVA GTFS-RT unreachable or stale** | Timeout `2500 ms`; check `header.timestamp` | Serve LKG snapshot up to 5 min; else rely on Google Routes `TRANSIT`. | Badge **`Scheduled (YRT live unavailable)`**. |
| **Google Routes `DRIVE` (`Pro`) quota hit or `429/5xx`** | Local daily SKU counter (e.g., cap at 150 Pro calls/day) + catch `429`/`5xx` | Retry once with `TRAFFIC_UNAWARE` (`Essentials`, no live traffic), or omit Drive card while returning Walk + Transit. | **`Drive (no live traffic)`** OR **`Drive ETA unavailable — retry`** while Walk vs Transit decision still renders cleanly. |
| **Google Routes completely down or quota exhausted** | Circuit breaker opens after 3 consecutive `5xx`/`429` | Return **Haversine walk estimate** (`distance × 1.35 urban detour ÷ 4.8 km/h`, tagged `estimated`) + cached direct TTC/GO/YRT next-departure arrivals if stops are near origin. | Banner: **`Live routing degraded — approx. walk & direct transit shown`**. |
| **All upstreams fail simultaneously** | Every `Promise.allSettled` branch returns `!ok` | Return explicit **HTTP 503** `{ code: "UPSTREAMS_UNAVAILABLE", retryAfterSec: 15 }` (never HTTP 200 `{}`). | Clean actionable error state with one-tap Retry and zero stack traces. |
| **Places Autocomplete unavailable / quota cap** | `429`/`5xx` or budget guard | Allow manual address/intersection submit or saved `place_id`/recent favorites (stored locally on device) + GPS origin. | Inline message: **`Search suggestions paused — enter full address or pick a saved place`**. |

### 3.2 ToS-Compliant Caching, Anti-Flap & Request-Coalescing Design

A strict architectural boundary separates **Open Government transit feeds** from **Google Maps Platform APIs**:

1. **Open Transit Feeds (TTC, GO, YRT/VIVA) — Server-Side Caching, Coalescing & Anti-Flap Guard:**
   - **Single-flight coalescing:** Concurrent user queries trigger **1** upstream fetch and share the parsed result.
   - **Anti-Flap LKG Rule (Critical for `gtfsrt.ttc.ca/trips/subway`):**
     ```ts
     // Never overwrite a valid cached transit snapshot with a 0-entity flap or frozen/regressing timestamp.
     function acceptSnapshot<T>(
       incoming: { headerTs: number; entities: T[] },
       previous: { headerTs: number; entities: T[] } | null,
       nowSec: number,
       maxLkgAgeSec = 90
     ): { data: T[]; observedAtSec: number; status: "live" | "stale" | "empty" } {
       const incomingValid = incoming.entities.length > 0 && incoming.headerTs >= (previous?.headerTs ?? 0);
       if (incomingValid) {
         const age = nowSec - incoming.headerTs;
         return { data: incoming.entities, observedAtSec: incoming.headerTs, status: age <= 60 ? "live" : "stale" };
       }
       if (previous && nowSec - previous.headerTs <= maxLkgAgeSec) {
         return { data: previous.entities, observedAtSec: previous.headerTs, status: "stale" };
       }
       return { data: [], observedAtSec: incoming.headerTs, status: "empty" };
     }
     ```
   - **Bounded Polling / TTLs & Cache-Header Override:**
     - Override `Cache-Control: private` from `bustime.ttc.ca/gtfsrt/*` before writing to edge cache, or store compact parsed JSON in Workers KV.
     - TTC `gtfsrt.ttc.ca/alerts/all` (~22.6 KB): **60s TTL** (safe on Workers Free hot path).
     - TTC `gtfsrt.ttc.ca/trips/subway` (83 entities, flaps ~17%): **20s poll**, LKG retain up to **90s**.
     - TTC `bustime.ttc.ca/gtfsrt/{vehicles,trips}` & `gtfsrt.ttc.ca/{trips/update,vehicles/position}` (100–599 KB uncompressed): **20s TTL** via background Cron / Paid Worker publishing compact stop-indexed JSON to KV (keeps hot `/api/compare` CPU `<2 ms`!).
     - GO Transit `Gtfs/Feed/TripUpdates`, `ServiceUpdate/Exceptions/All`, `Stop/NextService/{StopCode}`: **45–60s TTL** + strict global upstream cap (≤20 req/min) to prevent Metrolinx manual capability revocation.
     - YRT `rtu.york.ca/gtfsrealtime/{VehiclePositions,TripUpdates}`: **25s TTL** (background poller -> KV); `ServiceAlerts`: **90s TTL**.
     - Static GTFS ZIPs (27.5–63.0 MB): Refresh weekly via GitHub Actions checking `ETag` (`If-None-Match`), compiling a tiny `<1 MB` stop/route JSON lookup—never unzip in a Worker!
2. **Google Maps Platform (Routes, Places, Geocoding) — Zero Prohibited Caching; Strict Volume Hygiene:**
   - **Never cache Google route durations, polylines, or place details in a shared server cache** (violates Section 3.2.3).
   - **Permitted optimizations:**
     - Client-side Autocomplete debounce `>= 300 ms`, min 3 chars, always attach UUID `sessionToken` passed through to `Place Details Essentials`.
     - Explicit user submit/refresh only (never auto-poll Google Routes in the background).
     - In-flight request deduplication only (double-tap protection within a single request lifecycle).
     - Persist `place_id` indefinitely (Section 3) and optional `lat`/`lng` `<= 30 days` (`20.3`/`15.3`) on-device for Home/Work shortcuts.
     - Backend daily/monthly SKU circuit breakers (warn at 70%, shed `TRAFFIC_AWARE` -> `TRAFFIC_UNAWARE` at 90%, shed paid lookups at 98% of free cap).

### 3.3 Standardized Freshness & Confidence Contract (Backend → UI)

Every mode returned by `/api/compare` includes a uniform `freshness` object (aligned directly with `03-architecture-and-decision-model.md` and `04-ux-mobile-first.md`):

```ts
export type FreshnessStatus = "live" | "stale" | "scheduled" | "estimated" | "unavailable";

export interface FeedFreshness {
  status: FreshnessStatus; // live (<=60s), stale (61-300s), scheduled (timetable), estimated (haversine), unavailable
  source: "google_routes" | "ttc_gtfsrt" | "metrolinx_go" | "yrt_gtfsrt" | "haversine_fallback";
  observedAt: string; // ISO-8601 from upstream feed header.timestamp (NOT server clock!)
  ageSec: number;
  degradedReason?: "FEED_TIMEOUT" | "FEED_FLAP_LKG" | "SUBWAY_NO_LIVE" | "QUOTA_SHED_TRAFFIC" | "UPSTREAM_5XX";
}

export type ProviderResult<T> =
  | { ok: true; data: T; freshness: FeedFreshness }
  | { ok: false; code: "TIMEOUT" | "RATE_LIMITED" | "UPSTREAM_ERROR" | "NO_SERVICE"; retryable: boolean; provider: string };
```

### 3.4 SKU-Safe Google Maps Wire Payloads (Copy-Pasteable Templates)

Enforcing exact `X-Goog-FieldMask` headers eliminates accidental Pro ($10–$17/1k) or Enterprise ($15–$25/1k) billing spikes:

1. **Places Autocomplete (New) — `Autocomplete Session Usage` ($0 unlimited when paired with Place Details):**
   ```http
   POST https://places.googleapis.com/v1/places:autocomplete
   X-Goog-Api-Key: ${GOOGLE_MAPS_API_KEY}
   Content-Type: application/json

   {
     "input": "Union Station",
     "sessionToken": "<uuid-v4-per-search-session>",
     "includedRegionCodes": ["ca"],
     "locationBias": {
       "circle": { "center": { "latitude": 43.6532, "longitude": -79.3832 }, "radius": 50000.0 }
     }
   }
   ```
2. **Place Details (New) — Strictly `Place Details Essentials` (10,000 free/mo, $5/1k; NEVER include `displayName`!):**
   ```http
   GET https://places.googleapis.com/v1/places/${PLACE_ID}?sessionToken=<same-uuid-v4>
   X-Goog-Api-Key: ${GOOGLE_MAPS_API_KEY}
   X-Goog-FieldMask: id,location,formattedAddress
   ```
   *(Use the text label already returned by Autocomplete in the UI; fetching `displayName` in Place Details bumps the entire call to `Place Details Pro` at 5,000 free/mo and $17/1k!)*
3. **Routes API `Compute Routes` — Minimal Essentials & Traffic-Aware Pro Field Masks:**
   - **WALK (`Essentials`, 10k free/mo, $5/1k):**
     `POST https://routes.googleapis.com/directions/v2:computeRoutes`
     Header: `X-Goog-FieldMask: routes.duration,routes.distanceMeters`
     Body: `{ "origin": { "location": { "latLng": ... } }, "destination": { "placeId": "..." }, "travelMode": "WALK" }`
   - **TRANSIT (`Essentials`, 10k free/mo, $5/1k):**
     Header: `X-Goog-FieldMask: routes.duration,routes.distanceMeters,routes.legs.steps.transitDetails,routes.legs.steps.staticDuration,routes.legs.steps.travelMode`
     Body: `{ "origin": ..., "destination": ..., "travelMode": "TRANSIT", "departureTime": "<ISO-now>", "computeAlternativeRoutes": true }`
   - **DRIVE (`Pro` with live traffic = 5k free/mo, $10/1k; or `Essentials` fallback = `TRAFFIC_UNAWARE`):**
     Header: `X-Goog-FieldMask: routes.duration,routes.staticDuration,routes.distanceMeters`
     Body: `{ "origin": ..., "destination": ..., "travelMode": "DRIVE", "routingPreference": "TRAFFIC_AWARE" }` *(switch to `"TRAFFIC_UNAWARE"` automatically if daily Pro budget guard trips!)*

### 3.5 Contract & Fault-Injection Test Fixture Matrix (Handoff to `@test-strategist`)

To ensure backend integration & E2E suites catch real GTA transit failure modes without hitting live paid quotas on PRs (aligns with [`05-testing-and-environments.md`](./05-testing-and-environments.md)), record and fault-inject these 10 fixtures:

| # | Fixture / Fault Scenario | Simulated Upstream Behavior | Expected Backend + UI Assertion |
|---:|---|---|---|
| 1 | **TTC Subway 0-Entity Flap** | `gtfsrt.ttc.ca/trips/subway` returns 15 B binary (0 entities) 3s after 83-entity snapshot | LKG cache retains 83 entities (`status: "stale"` if >60s); **no false "No trains"** error. |
| 2 | **TTC Subway LKG Expiry / Line 5** | 0 entities persist >90s, or route is Line 5 Eglinton | Degrades cleanly to `scheduled` + attaches `alerts/subway` if active. |
| 3 | **Frozen Upstream Timestamp** | HTTP 200 protobuf with `header.timestamp` 10 minutes in the past | `ageSec > 300` detected via header (not server clock); badges `Scheduled / Stale`. |
| 4 | **`bustime` HTML Endpoint Mistake** | `200 text/html` payload (mimicking `/gtfsrt/tripupdates` trap) | Content-Type check rejects HTML before protobuf decode; logs `UPSTREAM_ERROR` + fallback. |
| 5 | **TTC Surface Bunching** | Two Route 504 vehicles 45s apart followed by 19-min gap | Bunching detector flags gap; deterministic scorer adds reliability penalty + plain-English reason. |
| 6 | **Metrolinx `403` Capability Strip** | `api.openmetrolinx.com` returns `403 Forbidden` | Opens 15-min GO circuit breaker; URL `?key=` **absent** from all logs; Walk & Drive still succeed. |
| 7 | **Google Routes `Pro` 429 / Cap** | `DRIVE` (`TRAFFIC_AWARE`) returns `429` or daily cap reached | Auto-falls back to `TRAFFIC_UNAWARE` (or omits Drive with retry); Walk vs Transit still succeeds. |
| 8 | **Google Routes Total Outage (`503`)** | All Routes endpoints fail / timeout >3s | Returns Haversine approx walk (`estimated`) + cached open transit arrivals + degraded banner. |
| 9 | **Overnight Zero-Transit Service** | `TRANSIT` returns empty `routes: []` (2:30 AM) | Explicit `NO_SERVICE` state (never `999999`!); ranks Walk vs Drive cleanly. |
| 10 | **Total Upstream Blackout** | All parallel fetches fail | Explicit **HTTP 503** JSON `{ code: "UPSTREAMS_UNAVAILABLE" }` (never HTTP 200 `{}`). |

---

## 4. Secret Management & API Security Plan

Walk-or-Wait's legacy 2019 repo risked key sprawl via ad-hoc environment config (and currently tracks `.env` in Git, as flagged in [`01-requirements-and-audit.md`](./01-requirements-and-audit.md)). Before deploying the re-architecture, rotate any legacy credentials, untrack `.env` cleanly from Git, and enforce **zero client-exposed secrets**:

1. **Server-Side Proxy Only:**
   - All calls to **Google Maps Platform** (Routes, Places Autocomplete/Details, Geocoding) and **Metrolinx GO API** execute exclusively inside the TypeScript backend / edge Worker proxy.
   - Browser clients talk **only** to Walk-or-Wait's own `/api/*` endpoints (protected by strict CORS origin allowlist, per-IP rate limiting e.g. 20 req/min, and Zod/Valibot input validation).
   - **Never** embed `GOOGLE_MAPS_API_KEY` or `METROLINX_API_KEY` in client bundles, `VITE_*` / `NEXT_PUBLIC_*` vars, HTML, or source control.
2. **Upstream Key Hardening & Log Hygiene:**
   - **Google Cloud API Keys:**
     - Create separate keys per environment (`dev`, `preview`, `prod`).
     - Restrict each key strictly to the 3 required APIs (`Routes API`, `Places API (New)`, `Geocoding API`).
     - Enforce server-side restrictions plus GCP daily quota ceilings and billing alerts at **50% / 80% / 100%** so a runaway loop or abuse cannot produce a surprise bill.
   - **Metrolinx GO API Key:**
     - Metrolinx passes the Access Key in the request query string (`?key=...`). **CRITICAL:** Explicitly strip/redact all query strings (`url.origin + url.pathname`) in HTTP error handlers, Sentry/telemetry breadcrumbs, and structured JSON logs so failed requests can never leak `?key=`.
     - Enforce a hard server-side rate limiter (e.g., max 20 upstream Metrolinx calls/min total across the deployment) to eliminate accidental key revocation.
3. **Environment Secret Isolation (Local vs CI vs Preview vs Prod):**
   - **Local Development:** `.env.local` / `.dev.vars` (strictly `.gitignore`d) + committed `.env.example` containing empty placeholders only. Run pre-commit / CI secret scanning (`gitleaks`) to block accidental commits.
   - **PR CI (GitHub Actions):** **Zero live API keys needed for PR checks!** Run contract/E2E tests against the Section 3.5 recorded HTTP fixtures (so fork PRs never access secrets and CI never burns Google quota or hammers Metrolinx).
   - **Scheduled Live Canary CI:** Isolated GitHub Environment (`canary`) holding low-quota keys, running 1–2×/day to validate real Google/TTC/GO/YRT endpoint health, flap rates, and schema compatibility.
   - **Feature-Based Preview Environments (Worker Previews):** Default PR previews to **fixture/mock mode** (safe, zero-cost preview URLs). When live-API preview verification is explicitly enabled on a trusted branch, inject dedicated **preview-scoped keys** with tight GCP daily caps (e.g., 100 req/day) behind access protection—**never** share the production Metrolinx key across unthrottled ephemeral previews.
   - **Production:** Platform-managed encrypted secrets (`wrangler secret put`) with quarterly rotation checklist and instant env kill-switches (`ENABLE_DRIVE_TRAFFIC`, `ENABLE_GO_LIVE`).

---

## 5. Risks, Gaps & Open Decisions

### Verified Risks & Data Gaps
1. **TTC Subway `/trips/subway` Flapping & Line 5 Omission:** `bustime.ttc.ca/gtfsrt` omits subways completely, and `gtfsrt.ttc.ca/trips/subway` (added June 2026) **intermittently flaps between ~83 live `trip_update` entities (Lines `1`, `2`, `4`, `6`) and 0-entity empty snapshots within 3 seconds (~17% observed rate), while omitting Line 5 Eglinton**. Requires mandatory Anti-Flap LKG caching + scheduled/alert fallback.
2. **Uncompressed 400–600 KB GTFS-RT Feeds & Edge CPU Caps:** Neither TTC nor YRT supports `gzip` or `ETag` on live GTFS-RT feeds, and `bustime.ttc.ca` emits `Cache-Control: private`. Decoding 600 KB protobufs on a hot request risks Cloudflare Workers Free's 10 ms CPU cap (must pre-parse via background poller/Paid Worker in Phase 2).
3. **Static GTFS ZIPs Exceed Edge Asset Limits:** Raw `SurfaceGTFS.zip` (63 MB), `GO-GTFS.zip` (36 MB), and `opendata_ttc_schedules.zip` (27.5 MB) exceed Cloudflare's 25 MiB asset limit and 128 MB Worker memory budget; require an offline/CI pre-indexing pipeline.
4. **Google Maps ToS Lock-In on Mapping UI:** Using Google Routes/Places **legally blocks** adding a Leaflet/OSM or Mapbox map later unless Google Routes/Places are swapped out (or only `Places UI Kit` is used). Confirming a **map-free card-first UX** (or committing to Google Maps Embed/JS if a map is ever added) is an explicit architecture decision.
5. **Google Field-Mask & Traffic SKU Cost Traps:** Requesting `displayName` in Place Details triples cost ($5 → $17/1k) and halves the free cap; enabling `TRAFFIC_AWARE` on every comparison halves Routes free capacity from 10k to 5k/month.
6. **Metrolinx Manual Key Revocation:** Over-polling GO endpoints causes Metrolinx to manually strip key capabilities, requiring manual intervention to restore.
7. **YRT Static GTFS Manual Refresh Gate:** Because `yrt.ca/google/google_transit.zip` returns `404` and requires a web form (`forms.yrt.ca/YRT-GTFS-Data`), automated standalone YRT schedule ingestion carries quarterly manual overhead (Google Routes `TRANSIT` sidesteps this for MVP).

### Open Decisions Requiring User Sign-Off
- **Map vs Map-Free UI:** Stay map-free (zero map cost, cleanest Google ToS compliance, fastest mobile UX) vs embed a Google Map later?
- **MVP Live Traffic Default:** Always query `DRIVE` with `TRAFFIC_AWARE` (5,000 free full comparisons/mo) vs make live-traffic `DRIVE` opt-in / toggleable (up to 10,000 free walk+transit comparisons/mo)?
- **Metrolinx Registration Timing:** Register for a Metrolinx GO Open Data Access Key during Phase 1 setup (free, zero downside) or wait until Phase 2 GO enrichment?

---

## 6. Recommended Integration Sequence

### Phase 1 — MVP (Fastest End-to-End 3-Mode GTA Decision at $0/mo)
1. **Google Maps Platform (Server-Side Proxy using Section 3.4 SKU-Safe Templates):**
   - `Places API (New)` Autocomplete (with UUID `sessionToken` + GTA `locationBias`) + `Place Details Essentials` (`id,location,formattedAddress`).
   - `Routes API` `Compute Routes` for `WALK` (Essentials), `TRANSIT` (Essentials — immediately covers TTC + GO + YRT/VIVA door-to-door!), and `DRIVE` (`TRAFFIC_AWARE` Pro, with budget-cap fallback to `TRAFFIC_UNAWARE`).
   - Include Google Maps logo/text attribution + Terms/Privacy footer links for map-free ToS compliance.
2. **TTC Official Service Alerts (`gtfsrt.ttc.ca/alerts/all?format=binary`, keyless, 22.6 KB, 60s server cache):**
   - Zero-auth, Workers-Free-safe CPU footprint, immediate commuter win: warns users if their recommended TTC subway/streetcar/bus line has an active delay, closure, or Ontario Line detour before they commit to waiting.

### Phase 2 — High-Fidelity Transit Reliability (Walk-or-Wait Differentiator)
3. **TTC Live Surface Headways, Bunching & LKG-Guarded Subway (`gtfsrt.ttc.ca` + `bustime.ttc.ca` + CI-Indexed Static GTFS):**
   - Run a lightweight background Cron / Paid Worker polling `gtfsrt.ttc.ca/trips/update`, `/vehicles/position` (`occupancy_status`), `/trips/detour`, and `/trips/subway` (wrapped in the Section 3.2 Anti-Flap LKG Guard for Lines `1, 2, 4, 6`), writing compact stop-indexed JSON to KV every 20s.
   - Surface bus bunching, ghost gaps, vehicle occupancy, and live subway countdowns with zero hot-path protobuf CPU overhead.
4. **GO Transit / Metrolinx Open Data API (Server-Cached, 45–60s TTL, ≤20 req/min Global Cap):**
   - Integrate `api/V1/Gtfs/Feed/TripUpdates`, `ServiceUpdate/Exceptions/All`, and `Stop/NextService/{StopCode}` for real-time GO train/bus cancellations, delays, and Union Station platform tracks, plus CI-indexed `GO-GTFS.zip`.

### Phase 3 — Regional Expansion & Cost-Scale Optionality
5. **YRT / VIVA Direct GTFS-RT (`https://rtu.york.ca/gtfsrealtime/{TripUpdates,VehiclePositions,ServiceAlerts}`):**
   - Add direct VIVA rapidway (`601`–`607`) headway/bunching enrichment once York Region static GTFS ingestion is wired via YRT's Open Data form (`forms.yrt.ca/YRT-GTFS-Data`).
6. **Scale Escape Valve (Triggered Automatically by Monthly Volume):**
   - At **~8,000–10,000 comparisons/month**, swap `RoutingProvider` to **HERE Routing + Public Transit** (~$12.50/mo vs Google's $100/mo).
   - Only evaluate self-hosted **OTP2** above **~25,000+ comparisons/month** (or if an interactive OSM/MapLibre basemap becomes a mandatory product requirement).
