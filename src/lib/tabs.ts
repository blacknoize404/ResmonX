import type { MsgKey } from "@/lib/i18n";

export type TabId =
  | "overview"
  | "cpu"
  | "memory"
  | "disk"
  | "network"
  | "processes"
  | "services"
  | "startup"
  | "programs"
  | "drivers"
  | "history"
  | "stats"
  | "gpu"
  | "battery"
  | "hardware"
  | "options";

// i18n key of the title shown in the top bar and sidebar per section
export const TITLES: Record<TabId, MsgKey> = {
  overview: "tab.overview",
  cpu: "tab.cpu",
  memory: "tab.memory",
  disk: "tab.disk",
  network: "tab.network",
  processes: "tab.processes",
  services: "tab.services",
  startup: "tab.startup",
  programs: "tab.programs",
  drivers: "tab.drivers",
  history: "tab.history",
  stats: "tab.stats",
  gpu: "tab.gpu",
  battery: "tab.battery",
  hardware: "tab.hardware",
  options: "tab.options",
};
