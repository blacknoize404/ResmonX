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

// DataTable groups for process tables: apps first, then background processes.
// Only applied while the table is sorted by name.
export function useProcGroups() {
  const { t } = useI18n();
  return useMemo(
    () => ({
      column: "name",
      of: (r: Pick<ProcessSnapshot, "app">) => (r.app ? 0 : 1),
      labels: [t("proc.apps"), t("proc.background")],
    }),
    [t],
  );
}
