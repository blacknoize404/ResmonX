import { useMemo } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/tables/DataTable";
import { ProcName } from "@/components/tables/ProcName";
import { NewTaskButton } from "@/components/process/NewTask";
import { fmtBytes, heat } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { nameOrPid } from "@/lib/filters";
import { colMax, PROC_TREE, useProcGroups } from "@/lib/procTree";
import { updateSettings, useSettings } from "@/lib/settings";
import { Segmented } from "@/components/layout/Segmented";
import type { ProcessSnapshot } from "@/lib/types";
import type { ViewProps } from "./props";

// parents show these as branch totals in tree mode
const TREE = {
  ...PROC_TREE,
  sum: ["threads", "cpu", "memory", "virtual_memory", "read_bps", "write_bps"] as const,
};

export function Processes({ snapshot: s }: ViewProps) {
  const { t } = useI18n();
  const { processTree, groupApps } = useSettings();
  const groups = useProcGroups();
  // column maxima for the per-cell heatmap
  const maxMem = colMax(s.processes, (p) => p.memory, processTree);
  const maxRead = colMax(s.processes, (p) => p.read_bps, processTree);
  const maxWrite = colMax(s.processes, (p) => p.write_bps, processTree);

  const columns = useMemo<ColumnDef<ProcessSnapshot, any>[]>(
    () => [
      {
        accessorKey: "name",
        header: t("col.process"),
        cell: ({ row }) => <ProcName p={row.original} />,
      },
      { accessorKey: "pid", header: "PID", sortDescFirst: true, meta: { num: true } },
      { accessorKey: "threads", header: t("col.threads"), sortDescFirst: true, meta: { num: true } },
      {
        accessorKey: "cpu",
        header: t("col.cpuPct"),
        sortDescFirst: true,
        meta: { num: true, cellStyle: (r) => heat(r.cpu / 100) },
        cell: ({ row }) => row.original.cpu.toFixed(1),
      },
      {
        accessorKey: "memory",
        header: "RAM",
        sortDescFirst: true,
        meta: { num: true, cellStyle: (r) => heat(r.memory / maxMem) },
        cell: ({ row }) => fmtBytes(row.original.memory),
      },
      {
        accessorKey: "virtual_memory",
        header: t("col.virtual"),
        sortDescFirst: true,
        meta: { num: true },
        cell: ({ row }) => fmtBytes(row.original.virtual_memory),
      },
      {
        accessorKey: "read_bps",
        header: t("col.readPs"),
        sortDescFirst: true,
        meta: { num: true, cellStyle: (r) => heat(r.read_bps / maxRead) },
        cell: ({ row }) => fmtBytes(row.original.read_bps, "/s"),
      },
      {
        accessorKey: "write_bps",
        header: t("col.writePs"),
        sortDescFirst: true,
        meta: { num: true, cellStyle: (r) => heat(r.write_bps / maxWrite) },
        cell: ({ row }) => fmtBytes(row.original.write_bps, "/s"),
      },
    ],
    [maxMem, maxRead, maxWrite, t],
  );

  return (
    <>
      <div className="section-head end">
        <NewTaskButton />
        <ProcViewToggle tree={processTree} />
      </div>
      <DataTable
        data={s.processes}
        columns={columns}
        initialSorting={[{ id: "cpu", desc: true }]}
        filter={{ placeholder: t("filter.processes"), fn: nameOrPid }}
        rowTarget={(r) => ({ pid: r.pid, name: r.name, exe: r.exe, windowPid: r.window_pid || undefined })}
        rowClass={(r) => (r.suspended ? "row-suspended" : undefined)}
        getRowId={(r) => String(r.pid)}
        tree={processTree ? TREE : undefined}
        groups={groupApps ? groups : undefined}
      />
    </>
  );
}

// List / tree switch shared by the process tables
export function ProcViewToggle({ tree }: { tree: boolean }) {
  const { t } = useI18n();
  return (
    <Segmented
      label={t("proc.view")}
      value={tree ? "tree" : "list"}
      onChange={(v) => updateSettings({ processTree: v === "tree" })}
      options={[
        { id: "list", label: t("proc.list") },
        { id: "tree", label: t("proc.tree") },
      ]}
    />
  );
}
