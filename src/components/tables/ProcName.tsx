import { AppWindow, PauseIcon } from "lucide-react";
import { ProcIcon } from "@/components/tables/ProcIcon";
import { useI18n } from "@/lib/i18n";

// Process name cell: exe icon, name, and a window mark for app processes.
export function ProcName({
  p,
}: {
  p: { exe: string; name: string; app: boolean; hung?: boolean; suspended?: boolean };
}) {
  const { t } = useI18n();
  return (
    <span className="pname">
      <ProcIcon exe={p.exe} />
      <span className="pname-text">{p.name}</span>
      {p.app && (
        <AppWindow className="app-mark" role="img" aria-label={t("proc.appMark")}>
          <title>{t("proc.appMark")}</title>
        </AppWindow>
      )}
      {p.hung && <span className="sev-text sev-warn hung-tag">{t("proc.hung")}</span>}
      {p.suspended && (
        <span className="suspended-tag">
          <PauseIcon aria-hidden="true" />
          {t("proc.suspended")}
        </span>
      )}
    </span>
  );
}
