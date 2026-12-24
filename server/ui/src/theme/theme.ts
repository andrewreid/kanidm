import { useSyncExternalStore } from "react";

export const THEMES = ["light", "dark", "system"] as const;
export type Theme = (typeof THEMES)[number];

const STORAGE_KEY = "kanidm-theme";
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

let theme = readTheme();

function readTheme(): Theme {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return THEMES.find((value) => value === stored) ?? "system";
  } catch {
    // The browser can be configured to refuse access to storage.
    return "system";
  }
}

function applyTheme(): void {
  const dark = theme === "dark" || (theme === "system" && systemDark.matches);
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.classList.toggle("light", !dark);
}

function changeTheme(next: Theme): void {
  theme = next;
  applyTheme();
  listeners.forEach((listener) => listener());
}

/** Apply the chosen theme, and follow changes made by the system or in other tabs. */
export function startTheme(): void {
  applyTheme();
  systemDark.addEventListener("change", applyTheme);
  window.addEventListener("storage", ({ key }) => {
    // The key is null if everything was cleared.
    if (key === STORAGE_KEY || key === null) {
      changeTheme(readTheme());
    }
  });
}

export function setTheme(next: Theme): void {
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // The choice still applies until the page is closed.
  }
  changeTheme(next);
}

export function useTheme(): Theme {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => theme,
  );
}
