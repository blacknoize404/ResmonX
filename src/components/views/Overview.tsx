import { useMemo, useState } from "react";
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
import { ServiceBadge } from "@/components/tables/ServiceBadge";
import { Subtabs } from "@/components/layout/Subtabs";
import { fmtBytes, heat } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { nameOrPid } from "@/lib/filters";
import { colMax, PROC_TREE, useProcGroups } from "@/lib/procTree";
import { useSettings } from "@/lib/settings";
import { ProcViewToggle } from "./Processes";
import type { ProcessSnapshot, ServiceSnapshot } from "@/lib/types";
import type { ViewProps } from "./props";

interface OvProc extends ProcessSnapshot {
  io: number;
  net: number;
}

// parents show these as branch totals in tree mode
const TREE = { ...PROC_TREE, sum: ["cpu", "memory", "io", "net", "threads"] as const };

export function Overview({ snapshot: s, history }: ViewProps) {
  const { t } = useI18n();
  const [sub, setSub] = useState<"proc" | "svc">("proc");
  const { processTree, groupApps } = useSettings();
  const groups = useProcGroups();

  const netByPid = useMemo(
    () => new Map(s.net_procs.map((p) => [p.pid, p.sent_bps + p.recv_bps])),
    [s.net_procs],
  );
  const rows = useMemo<OvProc[]>(
    () =>
      s.processes.map((p) => ({
        ...p,
        io: p.read_bps + p.write_bps,
        net: netByPid.get(p.pid) ?? 0,
      })),
    [s.processes, netByPid],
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

  const svcColumns = useMemo<ColumnDef<ServiceSnapshot, any>[]>(
    () => [
      { accessorKey: "name", header: t("col.service") },
      { accessorKey: "display", header: t("col.description") },
      {
        accessorKey: "pid",
        header: "PID",
        meta: { num: true },
        cell: ({ row }) => row.original.pid || "",
      },
      {
        accessorKey: "state",
        header: t("col.state"),
        cell: ({ row }) => <ServiceBadge state={row.original.state} />,
      },
    ],
    [t],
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
        <div className="subtabs-row">
          <Subtabs
            tabs={[
              { id: "proc", label: t("sub.processes") },
              { id: "svc", label: t("sub.services") },
            ]}
            active={sub}
            onChange={setSub}
          />
          {sub === "proc" && (
            <div className="subtabs-tools">
              <NewTaskButton />
              <ProcViewToggle tree={processTree} />
            </div>
          )}
        </div>
        {sub === "proc" && (
          <DataTable
            data={rows}
            columns={procColumns}
            initialSorting={[{ id: "cpu", desc: true }]}
            filter={{ placeholder: t("filter.processes"), fn: nameOrPid }}
            rowTarget={(r) => ({ pid: r.pid, name: r.name, exe: r.exe, windowPid: r.window_pid || undefined })}
            rowClass={(r) => (r.suspended ? "row-suspended" : undefined)}
            getRowId={(r) => String(r.pid)}
            tree={processTree ? TREE : undefined}
            groups={groupApps ? groups : undefined}
          />
        )}
        {sub === "svc" && (
          <DataTable
            data={s.services}
            columns={svcColumns}
            initialSorting={[{ id: "name", desc: false }]}
            getRowId={(r) => r.name}
          />
        )}
      </div>
    </div>
  );
}
