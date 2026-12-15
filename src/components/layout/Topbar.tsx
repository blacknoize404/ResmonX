import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AdminButton } from "@/components/layout/AdminButton";
import { AlertsButton } from "@/components/layout/AlertsButton";
import { UpdateButton } from "@/components/layout/UpdateButton";
import { WindowControls } from "@/components/layout/WindowControls";
import { sevClass } from "@/lib/format";
import { mainGpu } from "@/lib/gpu";
import { useI18n } from "@/lib/i18n";
import { useSettings } from "@/lib/settings";
import { updatesLocked } from "@/lib/tauri";
import type { Snapshot } from "@/lib/types";

// label + value; a percentage colors its value by severity (text keeps the meaning)
function Stat({ label, value, pct }: { label: string; value: string; pct?: number }) {
  return (
    <span className="stat">
      {label && <span className="stat-label">{label}</span>}
      <span className={pct === undefined ? undefined : `sev-text ${sevClass(pct)}`}>{value}</span>
    </span>
  );
}

// The topbar doubles as the titlebar (the window has no native chrome): drag
// on empty areas, double-click toggles maximize. Interactive children opt out.
const DRAG_EXCLUDE = "button, a, input, textarea, select, [role='button'], [data-no-drag]";

function onDragMouseDown(e: React.MouseEvent) {
  if (e.button !== 0 || (e.target as HTMLElement).closest(DRAG_EXCLUDE)) return;
  void getCurrentWindow().startDragging();
}

function onDragDoubleClick(e: React.MouseEvent) {
  if ((e.target as HTMLElement).closest(DRAG_EXCLUDE)) return;
  void getCurrentWindow().toggleMaximize();
}

export function Topbar({ title, snapshot: s }: { title: string; snapshot: Snapshot | null }) {
  const { t } = useI18n();
  const { checkUpdates } = useSettings();
  // --no-updates wins over Options; until it answers, no check runs
  const [locked, setLocked] = useState(true);
  useEffect(() => {
    void updatesLocked().then(setLocked, () => setLocked(false));
  }, []);
  const gpu = s ? mainGpu(s) : null;
  const memPct = s ? (s.memory.used / s.memory.total) * 100 : undefined;
  return (
    <header
      className="topbar"
      onMouseDown={onDragMouseDown}
      onDoubleClick={onDragDoubleClick}
    >
      <div className="view-title">{title}</div>
      <div className="topbar-right">
        <div className="topbar-stats">
          <Stat label="CPU" value={s ? `${s.cpu.usage.toFixed(0)}%` : "—"} pct={s?.cpu.usage} />
          <Stat label="" value={s ? `${(s.cpu.freq_mhz / 1000).toFixed(2)} GHz` : "— GHz"} />
          <Stat label="RAM" value={memPct !== undefined ? `${memPct.toFixed(0)}%` : "—"} pct={memPct} />
          <Stat
            label="GPU"
            value={gpu ? `${gpu.utilization.toFixed(0)}%` : t("na")}
            pct={gpu?.utilization}
          />
        </div>
        <AdminButton />
        <AlertsButton snapshot={s} />
        {checkUpdates && !locked && <UpdateButton />}
        <WindowControls />
      </div>
    </header>
  );
}
