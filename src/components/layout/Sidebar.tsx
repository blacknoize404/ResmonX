import type { ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { TITLES, type TabId } from "@/lib/tabs";

const TABS: { id: TabId; icon: ReactNode }[] = [
  {
    id: "overview",
    icon: <img className="nav-logo" src="/logo.svg" alt="" width={24} height={24} />,
  },
  {
    id: "cpu",
    icon: (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <rect x="6" y="6" width="8" height="8" rx="1" />
        <rect x="4.5" y="4.5" width="11" height="11" rx="2" />
        <path d="M8 4.5V2M12 4.5V2M8 15.5V18M12 15.5V18M4.5 8H2M4.5 12H2M15.5 8H18M15.5 12H18" />
      </svg>
    ),
  },
  {
    id: "memory",
    icon: (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <rect x="2.5" y="6" width="15" height="8" rx="1" />
        <path d="M6 14v2M10 14v2M14 14v2M6 9v2M10 9v2M14 9v2" />
      </svg>
    ),
  },
  {
    id: "disk",
    icon: (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <ellipse cx="10" cy="5.5" rx="6.5" ry="2.5" />
        <path d="M3.5 5.5v9c0 1.38 2.91 2.5 6.5 2.5s6.5-1.12 6.5-2.5v-9M3.5 10c0 1.38 2.91 2.5 6.5 2.5s6.5-1.12 6.5-2.5" />
      </svg>
    ),
  },
  {
    id: "network",
    icon: (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d="M3 13l4-4 3 3 7-7M17 5v4M17 5h-4" />
        <path d="M3 17h14" />
      </svg>
    ),
  },
  {
    id: "processes",
    icon: (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d="M4 5h12M4 10h12M4 15h12" />
        <circle cx="4" cy="5" r="0.5" />
      </svg>
    ),
  },
  {
    id: "services",
    icon: (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <rect x="3" y="3.5" width="14" height="5.5" rx="1.2" />
        <rect x="3" y="11" width="14" height="5.5" rx="1.2" />
        <path d="M6 6.25h1.5M6 13.75h1.5M11 6.25h3M11 13.75h3" />
      </svg>
    ),
  },
  {
    id: "startup",
    icon: (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d="M11 3h4.5a1.5 1.5 0 0 1 1.5 1.5v11a1.5 1.5 0 0 1-1.5 1.5H11" />
        <path d="M3 10h9M8.5 6.5 12 10l-3.5 3.5" />
      </svg>
    ),
  },
  {
    id: "programs",
    icon: (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <rect x="3" y="3" width="6" height="6" rx="1" />
        <rect x="11" y="3" width="6" height="6" rx="1" />
        <rect x="3" y="11" width="6" height="6" rx="1" />
        <path d="M14 11v6M11 14h6" />
      </svg>
    ),
  },
  {
    id: "drivers",
    icon: (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <rect x="5.5" y="5.5" width="9" height="9" rx="1.2" />
        <path d="M8 2.5v3M12 2.5v3M8 14.5v3M12 14.5v3M2.5 8h3M2.5 12h3M14.5 8h3M14.5 12h3" />
      </svg>
    ),
  },
  {
    id: "history",
    icon: (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d="M3.5 10a6.5 6.5 0 1 0 1.9-4.6" />
        <path d="M3 3.5v3h3M10 6.5V10l2.5 1.5" />
      </svg>
    ),
  },
  {
    id: "stats",
    icon: (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d="M3 3v14h14" />
        <path d="M6.5 13.5V10M10 13.5V6.5M13.5 13.5V8.5" />
      </svg>
    ),
  },
  {
    id: "gpu",
    icon: (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <rect x="2.5" y="5" width="15" height="10" rx="1.5" />
        <circle cx="7" cy="10" r="2.2" />
        <circle cx="13" cy="10" r="2.2" />
      </svg>
    ),
  },
  {
    id: "battery",
    icon: (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <rect x="2" y="6.5" width="13.5" height="7" rx="1.5" />
        <path d="M15.5 8.5H17a.8.8 0 0 1 .8.8v1.4a.8.8 0 0 1-.8.8h-1.5" />
        <path d="M9.5 8l-1.5 2h3l-1.5 2" />
      </svg>
    ),
  },
  {
    id: "hardware",
    icon: (
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <rect x="3.5" y="4" width="13" height="9" rx="1.2" />
        <path d="M2 16h16M7.5 7.5h5M7.5 10h3" />
      </svg>
    ),
  },
];

const OPTIONS_ICON = (
  <svg viewBox="0 0 20 20" aria-hidden="true">
    <path d="M16.14 8.58L18.19 8.64L18.19 11.36L16.14 11.42A6.3 6.3 0 0 1 15.35 13.33L16.75 14.83L14.83 16.75L13.33 15.35A6.3 6.3 0 0 1 11.42 16.14L11.36 18.19L8.64 18.19L8.58 16.14A6.3 6.3 0 0 1 6.67 15.35L5.17 16.75L3.25 14.83L4.65 13.33A6.3 6.3 0 0 1 3.86 11.42L1.81 11.36L1.81 8.64L3.86 8.58A6.3 6.3 0 0 1 4.65 6.67L3.25 5.17L5.17 3.25L6.67 4.65A6.3 6.3 0 0 1 8.58 3.86L8.64 1.81L11.36 1.81L11.42 3.86A6.3 6.3 0 0 1 13.33 4.65L14.83 3.25L16.75 5.17L15.35 6.67A6.3 6.3 0 0 1 16.14 8.58Z" />
    <circle cx="10" cy="10" r="2.6" />
  </svg>
);

// section order, for Ctrl+1…9 / Ctrl+Tab; Options last
export const TAB_ORDER: TabId[] = [...TABS.map((t) => t.id), "options"];

export function Sidebar({ active, onSelect }: { active: TabId; onSelect: (t: TabId) => void }) {
  const { t } = useI18n();
  return (
    <aside className="sidebar">
      <nav className="nav">
        {TABS.map((tab) => (
          <Tooltip key={tab.id}>
            <TooltipTrigger asChild>
              <button
                className={cn("nav-item", active === tab.id && "active")}
                onClick={() => onSelect(tab.id)}
                aria-label={t(TITLES[tab.id])}
              >
                {tab.icon}
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">{t(TITLES[tab.id])}</TooltipContent>
          </Tooltip>
        ))}
      </nav>
      <nav className="nav nav-bottom">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              className={cn("nav-item", active === "options" && "active")}
              onClick={() => onSelect("options")}
              aria-label={t(TITLES.options)}
            >
              {OPTIONS_ICON}
            </button>
          </TooltipTrigger>
          <TooltipContent side="right">{t(TITLES.options)}</TooltipContent>
        </Tooltip>
      </nav>
    </aside>
  );
}
