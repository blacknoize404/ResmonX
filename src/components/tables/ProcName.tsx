import { AppWindow } from "lucide-react";
import { ProcIcon } from "@/components/tables/ProcIcon";
import { useI18n } from "@/lib/i18n";

// Process name cell: exe icon, name, and a window mark for app processes.
export function ProcName({ p }: { p: { exe: string; name: string; app: boolean } }) {
  const { t } = useI18n();
  return (
    <span className="pname">
      <ProcIcon exe={p.exe} />
      {p.name}
      {p.app && (
        <AppWindow className="app-mark" role="img" aria-label={t("proc.appMark")}>
          <title>{t("proc.appMark")}</title>
        </AppWindow>
      )}
    </span>
  );
}
