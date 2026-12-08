import { useMemo } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import {
  BatteryCard,
  CpuCard,
  DiskCard,
  GpuCard,
  MemCard,
  NetCard,
} from "@/components/cards/resourceCards";
import { DataTable } from "@/components/tables/DataTable";
import { ProcName } from "@/components/tables/ProcName";
import { NewTaskButton } from "@/components/process/NewTask";
import { fmtBytes, heat } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { nameOrPid } from "@/lib/filters";
import { colMax, PROC_TREE, useProcGroups } from "@/lib/procTree";
import { useSettings } from "@/lib/settings";
import { ProcViewToggle } from "./Processes";
import { changeClass, withChanges, type TrackedProcess } from "@/lib/procChanges";
import type { ViewProps } from "./props";

type OvProc = TrackedProcess & {
  io: number;
  net: number;
};

// parents show these as branch totals in tree mode
const TREE = { ...PROC_TREE, sum: ["cpu", "memory", "io", "net", "threads"] as const };

export function Overview({ snapshot: s, history }: ViewProps) {
  const { t } = useI18n();
  const { processTree, groupApps, highlightChanges } = useSettings();
  const groups = useProcGroups();

  const netByPid = useMemo(
    () => new Map(s.net_procs.map((p) => [p.pid, p.sent_bps + p.recv_bps])),
    [s.net_procs],
  );
  const rows = useMemo<OvProc[]>(
    () =>
      (highlightChanges ? withChanges(s.processes) : s.processes).map((p) => ({
        ...p,
        io: p.read_bps + p.write_bps,
        net: netByPid.get(p.pid) ?? 0,
      })),
    [s.processes, netByPid, highlightChanges],
  );

  const maxMem = colMax(rows, (p) => p.memory, processTree);
  const maxDisk = colMax(rows, (p) => p.io, processTree);
  const maxNet = colMax(rows, (p) => p.net, processTree);
  const etw = s.etw;

  const procColumns = useMemo<ColumnDef<OvProc, any>[]>(
    () => [
      {
        accessorKey: "name",
        header: t("col.process"),
        cell: ({ row }) => <ProcName p={row.original} />,
      },
      { accessorKey: "pid", header: "PID", sortDescFirst: true, meta: { num: true } },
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
        accessorKey: "io",
        header: t("col.diskPs"),
        sortDescFirst: true,
        meta: { num: true, cellStyle: (r) => heat(r.io / maxDisk) },
        cell: ({ row }) => fmtBytes(row.original.io, "/s"),
      },
      {
        accessorKey: "net",
        header: t("col.netPs"),
        sortDescFirst: true,
        meta: { num: true, cellStyle: (r) => (etw ? heat(r.net / maxNet) : undefined) },
        cell: ({ row }) => (etw ? fmtBytes(row.original.net, "/s") : "—"),
      },
      { accessorKey: "threads", header: t("col.threads"), sortDescFirst: true, meta: { num: true } },
    ],
    [etw, maxMem, maxDisk, maxNet, t],
  );


  return (
    <div className="split">
      <aside className="split-aside">
        <h2 className="sr-only">{t("sec.summary")}</h2>
        <div className="cards stacked">
          <CpuCard s={s} history={history} />
          <MemCard s={s} history={history} />
          <NetCard s={s} history={history} />
          <DiskCard s={s} history={history} />
          {s.gpus.map((_, i) => (
            <GpuCard key={i} s={s} history={history} index={i} />
          ))}
          {s.battery && <BatteryCard s={s} history={history} />}
        </div>
      </aside>
      <div className="split-main">
        <h2 className="sr-only">{t("sec.detail")}</h2>
        <div className="section-head end">
          <NewTaskButton />
          <ProcViewToggle tree={processTree} />
        </div>
        <DataTable
          data={rows}
          columns={procColumns}
          initialSorting={[{ id: "cpu", desc: true }]}
          filter={{ placeholder: t("filter.processes"), fn: nameOrPid }}
          rowTarget={(r) =>
            r.change === "gone" ? null : { pid: r.pid, name: r.name, exe: r.exe, windowPid: r.window_pid || undefined }
          }
          rowClass={changeClass}
          exportName="overview"
          getRowId={(r) => String(r.pid)}
          tree={processTree ? TREE : undefined}
          groups={groupApps ? groups : undefined}
        />
      </div>
    </div>
  );
}
