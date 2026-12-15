import { useAdmin } from "@/lib/admin";
import { fmtBytes } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import type { Snapshot } from "@/lib/types";

function fmtUptime(s: number): string {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d > 0 ? `${d} d ${h} h` : `${h} h ${m} min`;
}

// Bottom line with the system totals always in view (System Explorer has one):
// processes, threads, handles, commit, uptime and whether monitoring runs with
// admin rights. Plain text; only the limited mode gets the state color.
export function StatusBar({ snapshot: s }: { snapshot: Snapshot }) {
  const { t } = useI18n();
  const { elevated } = useAdmin();
  const k = s.kernel;
  const items: [string, string][] = [
    [t("status.processes"), String(k.processes || s.processes.length)],
    [t("status.threads"), String(k.threads)],
    [t("status.handles"), k.handles.toLocaleString()],
    [t("status.commit"), `${fmtBytes(s.memory.commit)} / ${fmtBytes(s.memory.commit_limit)}`],
    [t("status.uptime"), fmtUptime(k.uptime_s)],
  ];
  return (
    <footer className="statusbar" aria-label={t("status.label")}>
      {items.map(([label, value]) => (
        <span key={label} className="statusbar-item">
          <span className="statusbar-label">{label}</span>
          <span className="mono">{value}</span>
        </span>
      ))}
      {elevated !== null && (
        <span className={elevated ? "statusbar-item statusbar-mode" : "statusbar-item statusbar-mode sev-text sev-warn"}>
          {t(elevated ? "status.admin" : "status.limited")}
        </span>
      )}
    </footer>
  );
}
