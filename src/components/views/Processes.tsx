import { useMemo } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/tables/DataTable";
import { ProcName } from "@/components/tables/ProcName";
import { NewTaskButton } from "@/components/process/NewTask";
import { fmtBytes, heat } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { procFilter } from "@/lib/filters";
import { colMax, PROC_TREE, useProcGroups } from "@/lib/procTree";
import { updateSettings, useSettings } from "@/lib/settings";
import { Segmented } from "@/components/layout/Segmented";
import { changeClass, withChanges, type TrackedProcess } from "@/lib/procChanges";
import type { ViewProps } from "./props";

// parents show these as branch totals in tree mode
const TREE = {
  ...PROC_TREE,
  sum: ["threads", "cpu", "memory", "virtual_memory", "read_bps", "write_bps"] as const,
};

// columns the "Columns" picker offers but the table starts without
const HIDDEN_BY_DEFAULT = [
  "services","company", "start_time", "exe", "cmdline"];

// start time: just the time today, the date too before that
function fmtStarted(unix: number): string {
  if (!unix) return "";
  const d = new Date(unix * 1000);
  const today = d.toDateString() === new Date().toDateString();
  return today
    ? d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleString(undefined, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function Processes({ snapshot: s }: ViewProps) {
  const { t } = useI18n();
  const { processTree, groupApps, highlightChanges } = useSettings();
  const groups = useProcGroups();
  const procs = useMemo<TrackedProcess[]>(
    () => (highlightChanges ? withChanges(s.processes) : s.processes),
    [s.processes, highlightChanges],
  );
  // column maxima for the per-cell heatmap
  const maxMem = colMax(procs, (p) => p.memory, processTree);
  const maxRead = colMax(procs, (p) => p.read_bps, processTree);
  const maxWrite = colMax(procs, (p) => p.write_bps, processTree);

  // services each process hosts (svchost and friends)
  const svcByPid = useMemo(() => {
    const m = new Map<number, string[]>();
    for (const v of s.services) if (v.pid) m.set(v.pid, [...(m.get(v.pid) ?? []), v.name]);
    return m;
  }, [s.services]);

  const columns = useMemo<ColumnDef<TrackedProcess, any>[]>(
    () => [
      {
        accessorKey: "name",
        header: t("col.process"),
        enableHiding: false,
        cell: ({ row }) => <ProcName p={row.original} />,
      },
      {
        accessorKey: "description",
        header: t("col.descr"),
        meta: { path: true },
        cell: ({ row }) => <span title={row.original.description}>{row.original.description}</span>,
      },
      { accessorKey: "pid", header: "PID", sortDescFirst: true, meta: { num: true } },
      { accessorKey: "user", header: t("col.user") },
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
      { accessorKey: "company", header: t("col.company") },
      {
        accessorKey: "start_time",
        header: t("col.started"),
        sortDescFirst: true,
        meta: { num: true, csv: (r) => (r.start_time ? new Date(r.start_time * 1000).toLocaleString() : "") },
        cell: ({ row }) => fmtStarted(row.original.start_time),
      },
      {
        accessorKey: "exe",
        header: t("col.path"),
        meta: { path: true },
        cell: ({ row }) => <span title={row.original.exe}>{row.original.exe}</span>,
      },
      {
        id: "services",
        header: t("col.services"),
        accessorFn: (r) => svcByPid.get(r.pid)?.join(", ") ?? "",
        meta: { path: true },
        cell: ({ row }) => {
          const v = svcByPid.get(row.original.pid)?.join(", ") ?? "";
          return <span title={v}>{v}</span>;
        },
      },
      {
        accessorKey: "cmdline",
        header: t("col.cmdline"),
        meta: { path: true },
        cell: ({ row }) => <span title={row.original.cmdline}>{row.original.cmdline}</span>,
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
        data={procs}
        columns={columns}
        initialSorting={[{ id: "cpu", desc: true }]}
        filter={{ placeholder: t("filter.processes"), fn: procFilter }}
        rowTarget={(r) =>
          r.change === "gone" ? null : { pid: r.pid, name: r.name, exe: r.exe, windowPid: r.window_pid || undefined }
        }
        rowClass={changeClass}
        getRowId={(r) => String(r.pid)}
        columnsKey="processes"
        exportName="processes"
        hiddenByDefault={HIDDEN_BY_DEFAULT}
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
