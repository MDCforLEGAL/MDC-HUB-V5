import { useCallback, useEffect, useState } from "react";

export type Theme = "dark" | "light" | "mono";

const THEME_KEY = "mdc-hub.theme.v2";
const THEME_COLORS: Record<Theme, string> = {
  dark: "#0a0a0b",
  light: "#f3f1ec",
  mono: "#050505",
};

function parseTheme(value: string | null | undefined): Theme {
  return value === "dark" || value === "light" || value === "mono" ? value : "mono";
}

function readTheme(): Theme {
  if (typeof document !== "undefined") {
    const initial = document.documentElement.dataset.theme;
    if (initial === "dark" || initial === "light" || initial === "mono") return initial;
  }

  try {
    return parseTheme(window.localStorage.getItem(THEME_KEY));
  } catch {
    return "mono";
  }
}

export function useTheme() {
  const [theme, setTheme] = useState<Theme>(readTheme);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.style.colorScheme = "dark";
    if (theme === "light") root.style.colorScheme = "light";

    try {
      window.localStorage.setItem(THEME_KEY, theme);
    } catch {
      // Private browsing can block storage; the theme still applies this visit.
    }

    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", THEME_COLORS[theme]);
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((current) => (current === "dark" ? "light" : "dark"));
  }, []);

  // The monochrome glass theme is a separate switch so dark/light stay unchanged.
  const toggleMono = useCallback(() => {
    setTheme((current) => (current === "mono" ? "dark" : "mono"));
  }, []);

  return { theme, toggleTheme, toggleMono };
}
