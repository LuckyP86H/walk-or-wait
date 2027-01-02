import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

const AXE_WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/**
 * Minimal browser-global shape for page.evaluate/addInitScript callbacks
 * so tests/e2e compiles cleanly under tsconfig.worker.json (ES2023 without DOM lib).
 */
interface BrowserAnimationLike {
  effect?: { getTiming?: () => { iterations?: number } } | null;
  finished: Promise<unknown>;
}

interface BrowserElementLike {
  click(): void;
}

interface BrowserStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

interface BrowserDocumentLike {
  documentElement: {
    scrollWidth: number;
    clientWidth: number;
    dataset: Record<string, string | undefined>;
  };
  getAnimations?: () => BrowserAnimationLike[];
  querySelector: (selector: string) => BrowserElementLike | null;
}

interface BrowserWindowLike {
  scrollTo: (x: number, y: number) => void;
  requestAnimationFrame: (cb: () => void) => number;
  document: BrowserDocumentLike;
  localStorage: BrowserStorageLike;
  navigator: Record<string, unknown>;
  PerformanceObserver?: new (
    callback: (list: {
      getEntries: () => Array<{ value?: number; hadRecentInput?: boolean }>;
    }) => void,
  ) => { observe: (opts: { type: string; buffered?: boolean }) => void };
  __cls?: number;
}

async function settleAnimations(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const win = globalThis as unknown as BrowserWindowLike;
    win.scrollTo(0, 0);
    const anims = win.document.getAnimations ? win.document.getAnimations() : [];
    const finite = anims.filter((anim) => {
      const timing = anim.effect?.getTiming?.();
      return (
        timing !== undefined &&
        typeof timing.iterations === "number" &&
        Number.isFinite(timing.iterations)
      );
    });
    if (finite.length > 0) {
      await Promise.race([
        Promise.all(finite.map((anim) => anim.finished.catch(() => {}))),
        new Promise((resolve) => setTimeout(resolve, 300)),
      ]);
    }
    await new Promise((resolve) => setTimeout(resolve, 220));
  });
}

async function expectZeroHorizontalOverflow(page: Page): Promise<void> {
  const { scrollWidth, clientWidth } = await page.evaluate(() => {
    const win = globalThis as unknown as BrowserWindowLike;
    return {
      scrollWidth: win.document.documentElement.scrollWidth,
      clientWidth: win.document.documentElement.clientWidth,
    };
  });
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
}

async function getThemeAttr(page: Page): Promise<string | undefined> {
  return page.evaluate(() => {
    const win = globalThis as unknown as BrowserWindowLike;
    return win.document.documentElement.dataset.theme;
  });
}

async function expectZeroSeriousAxeViolations(page: Page, label: string): Promise<void> {
  await settleAnimations(page);
  const results = await new AxeBuilder({ page }).withTags(AXE_WCAG_TAGS).analyze();
  const serious = results.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  expect(
    serious,
    `WCAG AA serious/critical violations (${label}): ${JSON.stringify(serious, null, 2)}`,
  ).toEqual([]);
}

test.describe("Walk-or-Wait Simplified UI E2E Flows, Trustworthiness, Accessibility & Resilience", () => {
  test("collapses into trip summary bar, persists recent trips, clears back to examples, serves PWA assets, and passes WCAG AA in Light & Dark", async ({
    page,
  }, testInfo) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(msg.text());
      }
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    // Verify zero-JS PWA assets return HTTP 200 with valid content
    const manifestRes = await page.request.get("/manifest.webmanifest");
    expect(manifestRes.status()).toBe(200);
    const manifestJson = (await manifestRes.json()) as {
      name?: string;
      display?: string;
      icons?: Array<{ src?: string }>;
    };
    expect(manifestJson.name).toBe("Walk-or-Wait");
    expect(manifestJson.display).toBe("standalone");
    expect(manifestJson.icons?.some((icon) => icon.src === "/icon.svg")).toBe(true);

    const iconRes = await page.request.get("/icon.svg");
    expect(iconRes.status()).toBe(200);
    expect(iconRes.headers()["content-type"] ?? "").toContain("svg");
    expect(await iconRes.text()).toContain("<svg");

    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText(/where are you headed/i);

    // Strictly 2 themes — zero 3rd "eye-protection" theme copy
    const bodyText = await page.locator("body").innerText();
    expect(bodyText).not.toMatch(/eye[- ]?protect|sepia|amber mode/i);
    await expectZeroHorizontalOverflow(page);

    // Idle state shows exactly 3 concise GTA quick scenarios (removed VIVA / degraded presets)
    await expect(page.getByTestId("quick-scenario-ttc-short")).toBeVisible();
    await expect(page.getByTestId("quick-scenario-ttc-bunched")).toBeVisible();
    await expect(page.getByTestId("quick-scenario-go-suburban")).toBeVisible();
    await expect(page.getByTestId("quick-scenario-viva-corridor")).toHaveCount(0);
    await expect(page.getByTestId("quick-scenario-ttc-degraded")).toHaveCount(0);

    // 1. Short TTC scenario collapses search form into trip-summary-bar
    await page.getByTestId("quick-scenario-ttc-short").click();
    const summaryBar = page.getByTestId("trip-summary-bar");
    await expect(summaryBar).toBeVisible();
    await expect(summaryBar).toContainText(/Union/i);
    await expect(summaryBar).toContainText(/Eaton Centre/i);
    await expect(page.getByTestId("origin-input")).toHaveCount(0);
    await expect(page.getByTestId("quick-scenario-ttc-short")).toHaveCount(0);

    // At most ONE calm status-notice strip (never stacked banners)
    await expect(page.getByTestId("status-notice")).toHaveCount(1);
    await expect(page.getByTestId("demo-mode-banner")).toBeVisible();
    await expect(page.getByTestId("demo-mode-banner")).toContainText(
      /do not use for real trip planning|not for real trips/i,
    );

    // Calibrated verdict card displays duration/range and never claims live "Recommended" in demo mode
    const verdictCard = page.getByTestId("verdict-card");
    await expect(verdictCard).toBeVisible();
    await expect(verdictCard).toContainText(/\d+(?:–\d+)?\s*min/i);
    await expect(verdictCard).toContainText(/Sample estimate|Close call/i);
    await expect(verdictCard).toContainText(/Simulated/i);
    await expect(verdictCard).not.toContainText("Recommended");

    await expect(page.getByTestId("mode-card-walk")).toBeVisible();
    await expect(page.getByTestId("mode-card-transit")).toBeVisible();
    await expect(page.getByTestId("mode-card-drive")).toBeVisible();

    // Expand native <details> trip breakdown ("Details") -> reveals legs & Open in Maps link
    const transitDetails = page.getByTestId("mode-card-transit").locator("details");
    await transitDetails.locator("summary").click();
    await expect(transitDetails).toHaveAttribute("open", "");
    await expect(transitDetails.getByRole("link", { name: /open in maps/i })).toBeVisible();

    // Refresh button re-runs the comparison cleanly
    await page.getByTestId("refresh-trip-btn").click();
    await expect(verdictCard).toBeVisible();
    await expect(summaryBar).toBeVisible();

    // Edit button expands inputs with preserved trip values, and Done collapses back
    await page.getByTestId("edit-trip-btn").click();
    await expect(page.getByTestId("origin-input")).toHaveValue(/Union Station/i);
    await expect(page.getByTestId("destination-input")).toHaveValue(/Eaton Centre/i);
    await page.getByRole("button", { name: /^done$/i }).click();
    await expect(summaryBar).toBeVisible();
    await expect(page.getByTestId("origin-input")).toHaveCount(0);

    // Verify Light theme WCAG AA & overflow
    await expectZeroHorizontalOverflow(page);
    await expectZeroSeriousAxeViolations(page, `${testInfo.project.name} result light`);

    // Toggle to Dark theme, verify data-theme + persistence + WCAG AA
    const initialTheme = await getThemeAttr(page);
    await page.getByTestId("theme-toggle").click();
    const toggledTheme = await getThemeAttr(page);
    expect(toggledTheme).toBe(initialTheme === "dark" ? "light" : "dark");

    await expectZeroHorizontalOverflow(page);
    await expectZeroSeriousAxeViolations(page, `${testInfo.project.name} result ${toggledTheme}`);

    // Reload: theme AND recent trip persist in reused 3-chip slot
    await page.reload();
    const persistedTheme = await getThemeAttr(page);
    expect(persistedTheme).toBe(toggledTheme);

    const recentTrip0 = page.getByTestId("recent-trip-0");
    await expect(recentTrip0).toBeVisible();
    await expect(recentTrip0).toContainText(/Union.*Eaton Centre/i);
    await expect(page.getByTestId("quick-scenario-ttc-short")).toHaveCount(0);

    // Clicking saved recent trip runs comparison in 1 tap
    await recentTrip0.click();
    await expect(page.getByTestId("trip-summary-bar")).toContainText(/Union/i);
    await expect(page.getByTestId("verdict-card")).toBeVisible();

    // Reload and clear recent trips -> restores the 3 quiet example buttons
    await page.reload();
    await page.getByTestId("clear-recent-trips").click();
    await expect(page.getByTestId("recent-trip-0")).toHaveCount(0);
    await expect(page.getByTestId("quick-scenario-ttc-bunched")).toBeVisible();

    // 2. Bunched streetcar -> Walk wins (single status notice)
    await page.getByTestId("quick-scenario-ttc-bunched").click();
    await expect(page.getByTestId("verdict-card")).toContainText(/walk/i);
    await expect(page.getByTestId("status-notice")).toHaveCount(1);

    // 3. GO Transit vs Drive
    await page.reload();
    await page.getByTestId("clear-recent-trips").click();
    await page.getByTestId("quick-scenario-go-suburban").click();
    await expect(page.getByTestId("verdict-card")).toContainText(/transit/i);
    await expect(page.getByTestId("status-notice")).toHaveCount(1);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("supports keyboard combobox 1-tap auto-submit on destination pick, swap, and inline form validation", async ({
    page,
  }, testInfo) => {
    await page.goto("/");

    // First Tab reaches skip-to-main-content link on Chromium (macOS WebKit skips <a> on plain Tab by OS default)
    const skipLink = page.getByRole("link", { name: /skip to main content/i });
    if (testInfo.project.name === "mobile-webkit") {
      await skipLink.focus();
      await expect(skipLink).toBeFocused();
    } else {
      await page.keyboard.press("Tab");
      await expect(skipLink).toBeFocused();
    }

    // Empty submit triggers accessible validation alert
    await page.getByTestId("compare-submit").click();
    await expect(page.getByTestId("origin-input")).toHaveAttribute("aria-invalid", "true");
    await expect(page.locator("#trip-form-feedback")).toHaveAttribute("role", "alert");

    // Keyboard combobox selection for Origin ("Union")
    const originInput = page.getByTestId("origin-input");
    await originInput.fill("Union");
    await expect(page.getByRole("listbox", { name: /from suggestions/i })).toBeVisible();
    await originInput.press("ArrowDown");
    await originInput.press("Enter");
    await expect(originInput).toHaveValue(/Union Station/i);

    // Keyboard combobox selection for Destination ("Eaton") triggers 1-tap auto-submit automatically!
    const destInput = page.getByTestId("destination-input");
    await destInput.fill("Eaton");
    await expect(page.getByRole("listbox", { name: /to suggestions/i })).toBeVisible();
    await destInput.press("ArrowDown");
    await destInput.press("Enter");

    await expect(page.getByTestId("trip-summary-bar")).toBeVisible();
    await expect(page.getByTestId("trip-summary-bar")).toContainText(/Union/i);
    await expect(page.getByTestId("trip-summary-bar")).toContainText(/Eaton Centre/i);
    await expect(page.getByTestId("verdict-card")).toBeVisible();

    // Expand edit form, swap Origin & Destination, and submit via compare-submit CTA
    await page.getByTestId("edit-trip-btn").click();
    await page.getByTestId("swap-btn").click();
    await expect(page.getByTestId("origin-input")).toHaveValue(/Eaton Centre/i);
    await expect(page.getByTestId("destination-input")).toHaveValue(/Union Station/i);

    await page.getByTestId("compare-submit").click();
    await expect(page.getByTestId("trip-summary-bar")).toContainText(/Eaton Centre.*Union/i);
    await expect(page.getByTestId("verdict-card")).toBeVisible();
  });

  test("handles geolocation granted without persisting GPS to recent trips, plus denied manual fallback (FR-01)", async ({
    page,
    context,
  }, testInfo) => {
    test.skip(
      testInfo.project.name === "mobile-webkit",
      "WebKit headless geolocation permission mocking differs from Chromium; verified in Chromium projects.",
    );

    // 1. Geolocation granted inside GTA (Union Station) -> auto-submits when destination is picked
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({ latitude: 43.6453, longitude: -79.3806 });

    await page.goto("/");
    await page.getByTestId("use-location-btn").click();
    await expect(page.getByTestId("origin-input")).toHaveValue("Current location");

    const destInput = page.getByTestId("destination-input");
    await destInput.fill("Eaton");
    await expect(page.getByRole("listbox", { name: /to suggestions/i })).toBeVisible();
    await destInput.press("ArrowDown");
    await destInput.press("Enter");
    await expect(page.getByTestId("verdict-card")).toBeVisible();

    // Privacy check: GPS "Current location" trip must NEVER be persisted in localStorage
    const storedRecent = await page.evaluate(() => {
      const win = globalThis as unknown as BrowserWindowLike;
      return win.localStorage.getItem("walk-or-wait-recent-trips");
    });
    expect(storedRecent ?? "").not.toContain("Current location");
    expect(storedRecent ?? "").not.toContain("43.6453");

    // Reload confirms no GPS recent-trip chip was saved
    await page.reload();
    await expect(page.getByTestId("recent-trip-0")).toHaveCount(0);
    await expect(page.getByTestId("quick-scenario-ttc-short")).toBeVisible();

    // 2. Geolocation denied -> clear inline alert + seamless manual typing fallback
    await page.addInitScript(() => {
      const win = globalThis as unknown as BrowserWindowLike;
      Object.defineProperty(win.navigator, "geolocation", {
        configurable: true,
        value: {
          getCurrentPosition: (_ok: unknown, err?: (geoErr: Record<string, unknown>) => void) => {
            err?.({
              code: 1,
              PERMISSION_DENIED: 1,
              POSITION_UNAVAILABLE: 2,
              TIMEOUT: 3,
              message: "User denied Geolocation",
            });
          },
        },
      });
    });

    await page.reload();
    await page.getByTestId("use-location-btn").click();
    await expect(page.locator("#trip-form-feedback")).toHaveAttribute("role", "alert");
    await expect(page.locator("#trip-form-feedback")).toContainText(/location permission denied/i);

    // User immediately types manually and succeeds
    await page.getByTestId("origin-input").fill("Union Station");
    await page.getByTestId("destination-input").fill("CF Toronto Eaton Centre");
    await page.getByTestId("compare-submit").click();
    await expect(page.getByTestId("trip-summary-bar")).toBeVisible();
    await expect(page.getByTestId("verdict-card")).toBeVisible();
  });

  test("renders single combined notice on St. George -> Bloor-Yonge degraded flow, recovers from 503 preserving inputs, and shows Google attribution", async ({
    page,
  }, testInfo) => {
    await page.goto("/");

    // 1. Search St. George -> Bloor-Yonge (auto-submits on destination selection) to trigger degraded TTC Line 2 flow
    const originInput = page.getByTestId("origin-input");
    await originInput.fill("St. George");
    await expect(page.getByRole("listbox", { name: /from suggestions/i })).toBeVisible();
    await originInput.press("ArrowDown");
    await originInput.press("Enter");

    const destInput = page.getByTestId("destination-input");
    await destInput.fill("Bloor-Yonge");
    await expect(page.getByRole("listbox", { name: /to suggestions/i })).toBeVisible();
    await destInput.press("ArrowDown");
    await destInput.press("Enter");

    // Must render AT MOST ONE status-notice combining demo + degraded disclosure (never two stacked banners)
    const statusNotices = page.getByTestId("status-notice");
    await expect(statusNotices).toHaveCount(1);
    await expect(statusNotices.getByTestId("demo-mode-banner")).toBeVisible();
    await expect(statusNotices.getByTestId("degraded-banner")).toBeVisible();

    const verdictCard = page.getByTestId("verdict-card");
    await expect(verdictCard).toBeVisible();
    await expect(verdictCard).toContainText(/\d+(?:–\d+)?\s*min/i);
    await expect(verdictCard).toContainText(
      /delayed|stale|scheduled|estimated|limited|close call/i,
    );

    await expectZeroSeriousAxeViolations(page, `${testInfo.project.name} degraded light`);

    // Also verify degraded warning surface contrast in Dark theme
    await page.getByTestId("theme-toggle").click();
    await expectZeroSeriousAxeViolations(page, `${testInfo.project.name} degraded dark`);
    await page.getByTestId("theme-toggle").click();

    // 2. Intercept POST /api/compare with brief delay -> verify fixed-height loading-skeleton, then HTTP 503 blackout -> verify preserved inputs + Retry recovery
    let failOnce = true;
    await page.route("**/api/compare", async (route) => {
      if (failOnce) {
        failOnce = false;
        await new Promise((resolve) => setTimeout(resolve, 250));
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            code: "UPSTREAMS_UNAVAILABLE",
            message: "Live travel providers are temporarily unavailable. Please try again shortly.",
            retryable: true,
            retryAfterSec: 15,
          }),
        });
        return;
      }
      await route.continue();
    });

    await page.getByTestId("refresh-trip-btn").click();
    await expect(page.getByTestId("loading-skeleton")).toBeVisible();
    await expect(page.getByTestId("error-panel")).toBeVisible();
    await expect(page.getByTestId("error-panel")).toHaveAttribute("role", "alert");

    // Verify trip inputs are preserved both in summary bar and when expanding edit form
    await expect(page.getByTestId("trip-summary-bar")).toContainText(/St\. George/i);
    await expect(page.getByTestId("trip-summary-bar")).toContainText(/Bloor-Yonge/i);
    await page.getByTestId("edit-trip-btn").click();
    await expect(page.getByTestId("origin-input")).toHaveValue(/St\. George/i);
    await expect(page.getByTestId("destination-input")).toHaveValue(/Bloor-Yonge/i);
    await expectZeroSeriousAxeViolations(page, `${testInfo.project.name} error`);

    // Retry recovers cleanly
    await page.getByTestId("retry-btn").click();
    await expect(page.getByTestId("verdict-card")).toBeVisible();
    await expect(page.getByTestId("error-panel")).toHaveCount(0);

    // 3. Live Google attribution compliance (FR-09) via intercepted live-shape payload
    await page.unroute("**/api/compare");
    await page.route("**/api/compare", async (route) => {
      const response = await route.fetch();
      const json = (await response.json()) as Record<string, unknown>;
      json.demoMode = false;
      json.degradedNotices = [];
      json.attributions = [
        {
          provider: "Google Maps",
          text: "Routing and place search powered by Google Maps.",
          termsUrl: "https://cloud.google.com/maps-platform/terms",
          privacyUrl: "https://policies.google.com/privacy",
        },
      ];
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(json),
      });
    });

    await page.getByTestId("refresh-trip-btn").click();
    await expect(page.getByTestId("status-notice")).toHaveCount(0);
    await expect(page.getByTestId("demo-mode-banner")).toHaveCount(0);
    const footer = page.getByTestId("attribution-footer");
    await expect(footer).toContainText("Google Maps");
    await expect(footer.getByRole("link", { name: "Terms" })).toHaveAttribute(
      "href",
      "https://cloud.google.com/maps-platform/terms",
    );
    await expect(footer.getByRole("link", { name: "Privacy" })).toHaveAttribute(
      "href",
      "https://policies.google.com/privacy",
    );
  });

  test("shows stale-tab notice inside single status strip after 3+ minutes and clears immediately on refresh", async ({
    page,
  }) => {
    await page.clock.install();
    await page.goto("/");

    await page.getByTestId("quick-scenario-ttc-short").click();
    await expect(page.getByTestId("verdict-card")).toBeVisible();
    await expect(page.getByTestId("status-notice")).toHaveCount(1);
    await expect(page.getByTestId("stale-result-notice")).toHaveCount(0);

    // Advance virtual clock beyond 3-minute staleness threshold + check interval
    await page.clock.fastForward("03:35");
    await expect(page.getByTestId("status-notice")).toHaveCount(1);
    await expect(page.getByTestId("stale-result-notice")).toBeVisible();
    await expect(page.getByTestId("stale-result-notice")).toContainText(/over 3 min old/i);

    // Refresh clears stale warning immediately while keeping single notice strip
    await page.getByTestId("refresh-trip-btn").click();
    await expect(page.getByTestId("verdict-card")).toBeVisible();
    await expect(page.getByTestId("stale-result-notice")).toHaveCount(0);
    await expect(page.getByTestId("status-notice")).toHaveCount(1);
  });

  test("cancels stale in-flight compare request so an older slow response never overwrites a newer trip", async ({
    page,
  }) => {
    let releaseSlowFirstRequest: () => void = () => {};
    const slowFirstGate = new Promise<void>((resolve) => {
      releaseSlowFirstRequest = resolve;
    });
    let compareRequestCount = 0;

    await page.route("**/api/compare", async (route) => {
      compareRequestCount += 1;
      const response = await route.fetch();
      const body = await response.text();
      if (compareRequestCount === 1) {
        await slowFirstGate;
      }
      await route
        .fulfill({
          status: response.status(),
          contentType: "application/json",
          body,
        })
        .catch(() => {
          // Expected when browser AbortController cancels request 1 in flight.
        });
    });

    await page.goto("/");

    // Start slow Request 1 (Union -> Eaton Centre)
    await page.getByTestId("quick-scenario-ttc-short").click();
    await expect(page.getByTestId("loading-skeleton")).toBeVisible();

    // Immediately edit and submit a newer fast Request 2 (King & Spadina -> Yonge-Dundas)
    await page.getByTestId("edit-trip-btn").click();
    await page.getByTestId("origin-input").fill("King & Spadina");
    await page.getByTestId("destination-input").fill("Yonge-Dundas");
    await page.getByTestId("compare-submit").click();

    await expect(page.getByTestId("trip-summary-bar")).toContainText(/King & Spadina/i);
    await expect(page.getByTestId("trip-summary-bar")).toContainText(/Yonge-Dundas/i);
    await expect(page.getByTestId("verdict-card")).toContainText(/walk/i);

    // Release slow Request 1 and verify newer Request 2 remains displayed with zero error flash
    releaseSlowFirstRequest();
    await page.waitForTimeout(150);
    await expect(page.getByTestId("trip-summary-bar")).toContainText(/King & Spadina/i);
    await expect(page.getByTestId("trip-summary-bar")).toContainText(/Yonge-Dundas/i);
    await expect(page.getByTestId("error-panel")).toHaveCount(0);
  });

  test("meets mobile 360px overflow, >=44px tap targets, CLS < 0.05, and 4x CPU responsiveness budgets", async ({
    page,
    context,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== "mobile-chromium",
      "CDP 4x CPU throttling and compact 360px mobile audit run on mobile-chromium.",
    );

    await page.addInitScript(() => {
      const win = globalThis as unknown as BrowserWindowLike;
      win.__cls = 0;
      if (win.PerformanceObserver) {
        new win.PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (!entry.hadRecentInput && typeof entry.value === "number") {
              win.__cls = (win.__cls ?? 0) + entry.value;
            }
          }
        }).observe({ type: "layout-shift", buffered: true });
      }
    });

    // Check compact 360x740 mobile viewport overflow
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto("/");
    await expectZeroHorizontalOverflow(page);

    // Verify >= 44x44px touch targets on primary idle interactive controls
    const idleControlIds = [
      "theme-toggle",
      "origin-input",
      "destination-input",
      "use-location-btn",
      "swap-btn",
      "compare-submit",
      "quick-scenario-ttc-short",
      "quick-scenario-ttc-bunched",
      "quick-scenario-go-suburban",
    ];
    for (const testId of idleControlIds) {
      const box = await page.getByTestId(testId).boundingBox();
      expect(box, `Bounding box for ${testId}`).not.toBeNull();
      if (box) {
        expect(box.width, `${testId} width`).toBeGreaterThanOrEqual(44);
        expect(box.height, `${testId} height`).toBeGreaterThanOrEqual(44);
      }
    }

    // Trigger comparison on 360px viewport and verify collapsed summary bar tap targets + CLS < 0.05 + zero overflow
    await page.getByTestId("quick-scenario-ttc-short").click();
    await expect(page.getByTestId("verdict-card")).toBeVisible();
    await expect(page.getByTestId("trip-summary-bar")).toBeVisible();
    await expectZeroHorizontalOverflow(page);

    for (const testId of ["edit-trip-btn", "refresh-trip-btn"]) {
      const box = await page.getByTestId(testId).boundingBox();
      expect(box, `Bounding box for ${testId}`).not.toBeNull();
      if (box) {
        expect(box.width, `${testId} width`).toBeGreaterThanOrEqual(44);
        expect(box.height, `${testId} height`).toBeGreaterThanOrEqual(44);
      }
    }

    const cls = await page.evaluate(() => {
      const win = globalThis as unknown as BrowserWindowLike;
      return win.__cls ?? 0;
    });
    expect(cls).toBeLessThan(0.05);

    // CDP 4x CPU throttle tap-to-paint latency budget (< 200ms)
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    const togglePaintMs = await page.evaluate(async () => {
      const win = globalThis as unknown as BrowserWindowLike;
      const btn = win.document.querySelector('[data-testid="theme-toggle"]');
      const t0 = performance.now();
      btn?.click();
      await new Promise<void>((resolve) =>
        win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve())),
      );
      return performance.now() - t0;
    });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });

    expect(togglePaintMs).toBeLessThan(200);
  });
});
