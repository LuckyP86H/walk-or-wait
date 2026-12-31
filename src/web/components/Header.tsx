import { Moon, Route, Sun } from "lucide-react";
import type { ThemeMode } from "../theme.ts";

interface HeaderProps {
  theme: ThemeMode;
  onToggleTheme: () => void;
}

export function Header({ theme, onToggleTheme }: HeaderProps) {
  const isDark = theme === "dark";

  return (
    <header
      className="sticky top-0 z-30 border-b"
      style={{
        backgroundColor: "var(--color-paper)",
        borderColor: "var(--color-rule)",
        paddingTop: "env(safe-area-inset-top, 0px)",
      }}
    >
      <div className="mx-auto flex min-h-[60px] max-w-[42.5rem] items-center justify-between gap-3 px-4">
        <div className="flex min-w-0 items-center gap-2">
          <Route
            className="h-6 w-6 shrink-0"
            style={{ color: "var(--color-accent)" }}
            aria-hidden="true"
          />
          <span
            className="truncate text-base font-bold tracking-tight"
            style={{ color: "var(--color-ink)" }}
          >
            Walk or Wait
          </span>
        </div>

        <button
          type="button"
          onClick={onToggleTheme}
          aria-pressed={isDark}
          aria-label={isDark ? "Switch to light theme" : "Switch to dark theme"}
          data-testid="theme-toggle"
          className="wow-btn-secondary inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-full px-3.5 py-2 text-sm font-medium"
        >
          {isDark ? (
            <Sun className="h-4 w-4 shrink-0" aria-hidden="true" />
          ) : (
            <Moon className="h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          <span>{isDark ? "Light" : "Dark"}</span>
        </button>
      </div>
    </header>
  );
}
