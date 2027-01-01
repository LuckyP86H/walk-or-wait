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
      return timing !== undefined && timing.iterations !== Number.POSITIVE_INFINITY;
    });
    if (finite.length > 0) {
      await Promise.race([
        Promise.all(finite.map((anim) => anim.finished.catch(() => {}))),
        new Promise((resolve) => setTimeout(resolve, 1000)),
      ]);
    }
    await new Promise((resolve) => setTimeout(resolve, 160));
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

test.describe("Walk-or-Wait Real App E2E Flows, Themes, Accessibility & Resilience", () => {
  test("completes quick GTA scenarios, expands trip details, and passes WCAG AA in Light & Dark themes", async ({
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

    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText(/where are you headed/i);

    // Strictly 2 themes — zero 3rd "eye-protection" theme copy
    const bodyText = await page.locator("body").innerText();
    expect(bodyText).not.toMatch(/eye[- ]?protect|sepia|amber mode/i);
    await expectZeroHorizontalOverflow(page);

    // 1. Short TTC scenario
    await page.getByTestId("quick-scenario-ttc-short").click();
    await expect(page.getByTestId("verdict-card")).toBeVisible();
    await expect(page.getByTestId("demo-mode-banner")).toBeVisible();
    await expect(page.getByTestId("demo-mode-banner")).toContainText(
      "Do not use them to plan a real trip",
    );
    await expect(page.getByTestId("mode-card-walk")).toBeVisible();
    await expect(page.getByTestId("mode-card-transit")).toBeVisible();
    await expect(page.getByTestId("mode-card-drive")).toBeVisible();

    // Expand native <details> trip breakdown
    const firstDetails = page.getByTestId("mode-card-transit").locator("details");
    await firstDetails.locator("summary").click();
    await expect(firstDetails).toHaveAttribute("open", "");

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

    await page.reload();
    const persistedTheme = await getThemeAttr(page);
    expect(persistedTheme).toBe(toggledTheme);

    // 2. Bunched streetcar -> Walk wins
    await page.getByTestId("quick-scenario-ttc-bunched").click();
    await expect(page.getByTestId("verdict-card")).toContainText(/walk/i);

    // 3. GO Transit vs Drive
    await page.getByTestId("quick-scenario-go-suburban").click();
    await expect(page.getByTestId("verdict-card")).toContainText(/transit/i);

    // 4. VIVA corridor
    await page.getByTestId("quick-scenario-viva-corridor").click();
    await expect(page.getByTestId("verdict-card")).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("supports keyboard-only combobox search, swap, and inline form validation", async ({
    page,
  }, testInfo) => {
    await page.goto("/");

    // First Tab reaches skip-to-planner link on Chromium (macOS WebKit skips <a> on plain Tab by OS default)
    const skipLink = page.getByRole("link", { name: /skip to trip planner/i });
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

    // Keyboard combobox selection for Destination ("Eaton")
    const destInput = page.getByTestId("destination-input");
    await destInput.fill("Eaton");
    await expect(page.getByRole("listbox", { name: /to suggestions/i })).toBeVisible();
    await destInput.press("ArrowDown");
    await destInput.press("Enter");
    await expect(destInput).toHaveValue(/Eaton Centre/i);

    // Swap Origin & Destination
    await page.getByTestId("swap-btn").click();
    await expect(originInput).toHaveValue(/Eaton Centre/i);
    await expect(destInput).toHaveValue(/Union Station/i);

    // Submit full keyboard-selected trip
    await page.getByTestId("compare-submit").click();
    await expect(page.getByTestId("verdict-card")).toBeVisible();
  });

  test("handles geolocation granted and geolocation denied manual fallback cleanly (FR-01)", async ({
    page,
    context,
  }, testInfo) => {
    test.skip(
      testInfo.project.name === "mobile-webkit",
      "WebKit headless geolocation permission mocking differs from Chromium; verified in Chromium projects.",
    );

    // 1. Geolocation granted inside GTA (Union Station)
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({ latitude: 43.6453, longitude: -79.3806 });

    await page.goto("/");
    await page.getByTestId("use-location-btn").click();
    await expect(page.getByTestId("origin-input")).toHaveValue("Current location");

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
    await expect(page.locator("#trip-form-feedback")).toContainText(/permission was denied/i);

    // User immediately types manually and succeeds
    await page.getByTestId("origin-input").fill("Union Station");
    await page.getByTestId("destination-input").fill("CF Toronto Eaton Centre");
    await page.getByTestId("compare-submit").click();
    await expect(page.getByTestId("verdict-card")).toBeVisible();
  });

  test("renders degraded TTC feed banner, 503 error recovery preserving inputs, and Google attribution footer", async ({
    page,
  }, testInfo) => {
    await page.goto("/");

    // 1. Degraded TTC Line 2 scenario
    await page.getByTestId("quick-scenario-ttc-degraded").click();
    await expect(page.getByTestId("degraded-banner")).toBeVisible();
    await expect(page.getByTestId("verdict-card")).toBeVisible();
    await expectZeroSeriousAxeViolations(page, `${testInfo.project.name} degraded`);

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

    await page.getByTestId("quick-scenario-ttc-short").click();
    await expect(page.getByTestId("loading-skeleton")).toBeVisible();
    await expect(page.getByTestId("error-panel")).toBeVisible();
    await expect(page.getByTestId("error-panel")).toHaveAttribute("role", "alert");
    await expect(page.getByTestId("origin-input")).toHaveValue(/Union Station/i);
    await expect(page.getByTestId("destination-input")).toHaveValue(/Eaton Centre/i);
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

    await page.getByTestId("quick-scenario-ttc-short").click();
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

    // Verify >= 44x44px touch targets on primary interactive controls
    const controlIds = [
      "theme-toggle",
      "origin-input",
      "destination-input",
      "use-location-btn",
      "swap-btn",
      "compare-submit",
      "quick-scenario-ttc-short",
    ];
    for (const testId of controlIds) {
      const box = await page.getByTestId(testId).boundingBox();
      expect(box, `Bounding box for ${testId}`).not.toBeNull();
      if (box) {
        expect(box.width, `${testId} width`).toBeGreaterThanOrEqual(44);
        expect(box.height, `${testId} height`).toBeGreaterThanOrEqual(44);
      }
    }

    // Trigger comparison on 360px viewport and verify CLS < 0.05 + zero overflow
    await page.getByTestId("quick-scenario-ttc-short").click();
    await expect(page.getByTestId("verdict-card")).toBeVisible();
    await expectZeroHorizontalOverflow(page);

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
