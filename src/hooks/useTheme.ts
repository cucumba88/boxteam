import { useState, useEffect, useContext, createContext } from "react";
import { onStored, personalChanged } from "../lib/personalChanged";

export type ThemeMode = "dark" | "light" | "system";
type ResolvedTheme = "dark" | "light";
const STORAGE_KEY = "boxteam-theme";

function getSystemTheme(): ResolvedTheme {
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function applyTheme(resolved: ResolvedTheme): void {
  document.documentElement.setAttribute("data-theme", resolved);
  // The status bar of the installed app takes the colour of the page.
  const color = getComputedStyle(document.documentElement).getPropertyValue("--color-bg").trim();
  if (color) document.querySelector('meta[name="theme-color"]')?.setAttribute("content", color);
}

function readStoredTheme(): ThemeMode {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored === "light" || stored === "dark" || stored === "system")
    return stored;
  return "system";
}

interface ThemeContextValue {
  theme: ThemeMode;
  resolvedTheme: ResolvedTheme;
  setTheme: (theme: ThemeMode) => void;
}

export const ThemeContext = createContext<ThemeContextValue | null>(null);

export function useThemeProvider(): ThemeContextValue {
  const [theme, setThemeState] = useState<ThemeMode>(() => readStoredTheme());

  const resolvedTheme: ResolvedTheme =
    theme === "system" ? getSystemTheme() : theme;

  useEffect(() => {
    applyTheme(resolvedTheme);
    localStorage.setItem(STORAGE_KEY, theme);
  }, [theme, resolvedTheme]);

  useEffect(() => {
    if (theme !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const handler = () => {
      applyTheme(mq.matches ? "dark" : "light");
    };
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, [theme]);

  useEffect(() => onStored(STORAGE_KEY, () => setThemeState(readStoredTheme())), []);

  const setTheme = (next: ThemeMode) => {
    setThemeState(next);
    // Stored by the effect above, before the sync looks.
    personalChanged();
  };

  return { theme, resolvedTheme, setTheme };
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used inside ThemeProvider");
  return ctx;
}
