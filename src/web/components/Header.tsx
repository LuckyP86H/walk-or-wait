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
      <div className="mx-auto flex min-h-[52px] max-w-[42.5rem] items-center justify-between gap-3 px-4">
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
          aria-label={isDark ? "Switch to light theme" : "Switch to dark theme"}
          data-testid="theme-toggle"
          className="wow-btn-secondary inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full"
        >
          {isDark ? (
            <Sun className="h-4 w-4 shrink-0" aria-hidden="true" />
          ) : (
            <Moon className="h-4 w-4 shrink-0" aria-hidden="true" />
          )}
        </button>
      </div>
    </header>
  );
}
