import { useMemo } from "react";
import { useI18n } from "@/lib/i18n";
import type { ProcessSnapshot } from "@/lib/types";

type TreeNode = Pick<ProcessSnapshot, "pid" | "parent">;

// DataTable tree config for process rows (stable object: no re-shaping per render)
export const PROC_TREE = {
  parentId: (r: Pick<ProcessSnapshot, "parent">) => (r.parent ? String(r.parent) : null),
};

// Largest value a row shows for `key`: in tree mode a parent shows its whole
// branch, so the heatmap must scale to the biggest branch, not the biggest process.
export function colMax<T extends TreeNode>(rows: T[], key: (r: T) => number, tree: boolean): number {
  if (!tree) return Math.max(1, ...rows.map(key));
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const totals = new Map<number, number>();
  for (const r of rows) {
    const v = key(r);
    const seen = new Set<number>();
    // add the row's own value to itself and every ancestor (cycle-safe)
    for (let cur: T | undefined = r; cur && !seen.has(cur.pid); cur = byPid.get(cur.parent)) {
      seen.add(cur.pid);
      totals.set(cur.pid, (totals.get(cur.pid) ?? 0) + v);
    }
  }
  return Math.max(1, ...totals.values());
}

// Task Manager's "Windows processes": the kernel's own pseudo-processes and the
// core system programs, by name. Those programs also have to live in the
// Windows folder (or hide their path from us, as protected ones do), so a
// look-alike svchost.exe elsewhere stays a background process.
const KERNEL = new Set(["system", "system idle process", "registry", "memory compression", "secure system"]);
const SYSTEM_EXES = new Set([
  "smss.exe", "csrss.exe", "wininit.exe", "winlogon.exe", "services.exe", "lsass.exe",
  "lsaiso.exe", "svchost.exe", "fontdrvhost.exe", "dwm.exe", "conhost.exe", "explorer.exe",
  "spoolsv.exe", "sihost.exe", "taskhostw.exe", "ctfmon.exe",
]);
const WINDIR = /^[a-z]:\\windows\\/i;
export function isWindowsProcess(r: Pick<ProcessSnapshot, "name" | "exe">): boolean {
  const name = r.name.toLowerCase();
  if (KERNEL.has(name)) return true;
  return SYSTEM_EXES.has(name) && (r.exe === "" || WINDIR.test(r.exe));
}

// DataTable groups for process tables: apps, background processes, then
// Windows processes, like Task Manager. Only applied while sorted by name.
export function useProcGroups() {
  const { t } = useI18n();
  return useMemo(
    () => ({
      column: "name",
      of: (r: Pick<ProcessSnapshot, "app" | "name" | "exe">) => (r.app ? 0 : isWindowsProcess(r) ? 2 : 1),
      labels: [t("proc.apps"), t("proc.background"), t("proc.windows")],
    }),
    [t],
  );
}
