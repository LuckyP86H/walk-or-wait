/**
 * Theme management for Walk-or-Wait.
 * Strictly TWO themes: "light" (daytime readability) and "dark" (evening comfort).
 * No third "eye-protection" theme is permitted.
 */
export type ThemeMode = "light" | "dark";

export const THEME_STORAGE_KEY = "walk-or-wait-theme";

function readStoredTheme(): ThemeMode | null {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "light" || stored === "dark") {
      return stored;
    }
    return null;
  } catch {
    return null;
  }
}

function detectSystemTheme(): ThemeMode {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "light";
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function getInitialTheme(): ThemeMode {
  if (typeof window === "undefined") {
    return "light";
  }
  return readStoredTheme() ?? detectSystemTheme();
}

export function applyTheme(mode: ThemeMode, persist = false): void {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = mode;
  }
  if (persist && typeof window !== "undefined") {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, mode);
    } catch {
      // Private browsing / restricted storage: theme still applies in-memory.
    }
  }
}

export function initTheme(): ThemeMode {
  const initial = getInitialTheme();
  applyTheme(initial, false);
  return initial;
}

export function nextTheme(current: ThemeMode): ThemeMode {
  return current === "dark" ? "light" : "dark";
}
