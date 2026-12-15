// App preferences (persisted in localStorage, shared by the main window and the
// widget). Language, autostart and alert thresholds keep their own stores.
import { useSyncExternalStore } from "react";
import type { TabId } from "@/lib/tabs";

export interface Settings {
  pollMs: number; // snapshot refresh interval
  startTab: TabId; // section shown when the main window opens
  coreView: "bars" | "graphs"; // CPU logical cores: load bars or mini graphs
  processTree: boolean; // process tables grouped by parent
  heatmap: boolean; // tinted numeric cells by intensity
  // per table (DataTable columnsKey): column ids the user chose to show / hide;
  // columns missing from both follow the table's defaults
  columns: Record<string, Record<string, boolean>>;
  // per table (columnsKey): widths in px of the columns the user resized
  colWidths: Record<string, Record<string, number>>;
  groupApps: boolean; // sorted by name, process tables split into apps / background
  highlightChanges: boolean; // mark processes that just started / ended
  statusBar: boolean; // bottom line with system totals
  checkUpdates: boolean; // look for a new version at startup + show the update button
}

export const DEFAULT_SETTINGS: Settings = {
  pollMs: 1500,
  startTab: "overview",
  coreView: "bars",
  processTree: false,
  heatmap: true,
  groupApps: true,
  highlightChanges: true,
  statusBar: true,
  checkUpdates: true,
  columns: {},
  colWidths: {},
};

export const POLL_CHOICES = [1000, 1500, 2000, 3000, 5000];

const KEY = "settings";
const listeners = new Set<() => void>();
let current = load();

function load(): Settings {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function getSettings(): Settings {
  return current;
}

export function updateSettings(patch: Partial<Settings>) {
  current = { ...current, ...patch };
  localStorage.setItem(KEY, JSON.stringify(current));
  listeners.forEach((l) => l());
}

export function resetSettings() {
  current = DEFAULT_SETTINGS;
  localStorage.removeItem(KEY);
  listeners.forEach((l) => l());
}

// the other window changed it
window.addEventListener("storage", (e) => {
  if (e.key !== KEY) return;
  current = load();
  listeners.forEach((l) => l());
});

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useSettings(): Settings {
  return useSyncExternalStore(subscribe, getSettings);
}
