import { useMemo, useState, useEffect } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { DiskCard } from "@/components/cards/resourceCards";
import { MetricCard } from "@/components/cards/MetricCard";
import { Sparkline } from "@/components/cards/Sparkline";
import { DataTable } from "@/components/tables/DataTable";
import { ProcIcon } from "@/components/tables/ProcIcon";
import { Subtabs } from "@/components/layout/Subtabs";
import { OpenFiles } from "@/components/disk/OpenFiles";
import { Storage } from "@/components/disk/Storage";
import { AdminNotice } from "@/components/layout/AdminButton";
import { fmtBytes, heat } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { nameOrPid } from "@/lib/filters";
import type { FileActivitySnapshot, ProcessSnapshot } from "@/lib/types";
import type { ViewProps } from "./props";
import { useFilterIntent } from "@/lib/launchIntent";

interface FileRow extends FileActivitySnapshot {
  io: number;
}

interface DiskProc extends ProcessSnapshot {
  io: number;
}

export function Disk({ snapshot: s, history }: ViewProps) {
  const { t } = useI18n();
  const [sub, setSub] = useState<"storage" | "open" | "files" | "proc">("storage");
  // --path: "who holds this file" lives in In use
  const pathIntent = useFilterIntent("openfiles");
  useEffect(() => {
    if (pathIntent !== null) setSub("open");
  }, [pathIntent]);
  const read = s.processes.reduce((a, p) => a + p.read_bps, 0);
  const write = s.processes.reduce((a, p) => a + p.write_bps, 0);
  const busiest = s.disks.reduce((m, d) => Math.max(m, d.active_pct), 0);

  // per-column maxima for the heatmap
  const procMaxRead = Math.max(1, ...s.processes.map((p) => p.read_bps));
  const procMaxWrite = Math.max(1, ...s.processes.map((p) => p.write_bps));
  const fileMaxRead = Math.max(1, ...s.file_activity.map((f) => f.read_bps));
  const fileMaxWrite = Math.max(1, ...s.file_activity.map((f) => f.write_bps));

  // File activity pre-sorted by total I/O (computed, not a column).
  const fileRows = useMemo<FileRow[]>(
    () =>
      [...s.file_activity]
        .map((f) => ({ ...f, io: f.read_bps + f.write_bps }))
        .sort((a, b) => b.io - a.io),
    [s.file_activity],
  );

  // Processes with disk I/O, pre-sorted by total I/O (computed, not a column).
  const procRows = useMemo<DiskProc[]>(
    () =>
      s.processes
        .filter((p) => p.read_bps > 0 || p.write_bps > 0)
        .map((p) => ({ ...p, io: p.read_bps + p.write_bps }))
        .sort((a, b) => b.io - a.io),
    [s.processes],
  );

  const fileColumns = useMemo<ColumnDef<FileRow, any>[]>(
    () => [
      {
        accessorKey: "name",
        header: t("col.process"),
        cell: ({ row }) => row.original.name,
      },
      { accessorKey: "pid", header: "PID", sortDescFirst: true, meta: { num: true } },
      {
        accessorKey: "file",
        header: t("col.file"),
        meta: { path: true },
        cell: ({ row }) => <span title={row.original.file}>{row.original.file}</span>,
      },
      {
        accessorKey: "read_bps",
        header: t("col.readPs"),
        sortDescFirst: true,
        meta: { num: true, cellStyle: (r) => heat(r.read_bps / fileMaxRead) },
        cell: ({ row }) => fmtBytes(row.original.read_bps, "/s"),
      },
      {
        accessorKey: "write_bps",
        header: t("col.writePs"),
        sortDescFirst: true,
        meta: { num: true, cellStyle: (r) => heat(r.write_bps / fileMaxWrite) },
        cell: ({ row }) => fmtBytes(row.original.write_bps, "/s"),
      },
    ],
    [fileMaxRead, fileMaxWrite, t],
  );

  const procColumns = useMemo<ColumnDef<DiskProc, any>[]>(
    () => [
      {
        accessorKey: "name",
        header: t("col.process"),
        cell: ({ row }) => (
          <span className="pname">
            <ProcIcon exe={row.original.exe} />
            <span className="pname-text">{row.original.name}</span>
          </span>
        ),
      },
      { accessorKey: "pid", header: "PID", sortDescFirst: true, meta: { num: true } },
      {
        accessorKey: "read_bps",
        header: t("col.readPs"),
        sortDescFirst: true,
        meta: { num: true, cellStyle: (r) => heat(r.read_bps / procMaxRead) },
        cell: ({ row }) => fmtBytes(row.original.read_bps, "/s"),
      },
      {
        accessorKey: "write_bps",
        header: t("col.writePs"),
        sortDescFirst: true,
        meta: { num: true, cellStyle: (r) => heat(r.write_bps / procMaxWrite) },
        cell: ({ row }) => fmtBytes(row.original.write_bps, "/s"),
      },
    ],
    [procMaxRead, procMaxWrite, t],
  );

  return (
    <div className="split">
      <aside className="split-aside">
        <h2 className="sr-only">{t("sec.summary")}</h2>
        <div className="cards stacked">
          <DiskCard s={s} history={history} />
          <MetricCard
            title={t("card.readTotal")}
            value={fmtBytes(read, "/s")}
            detail=""
          >
            <Sparkline
              values={history.read}
              max={Math.max(...history.read, 1024 * 512)}
            />
          </MetricCard>
          <MetricCard
            title={t("card.writeTotal")}
            value={fmtBytes(write, "/s")}
            detail=""
          >
            <Sparkline
              values={history.write}
              max={Math.max(...history.write, 1024 * 512)}
            />
          </MetricCard>
          <MetricCard
            title={t("card.busiest.title")}
            value={`${busiest.toFixed(0)}%`}
            detail={t("card.busiest.detail", { n: s.disks.length })}
          />
        </div>
      </aside>
      <div className="split-main">
        <h2 className="sr-only">{t("sec.detail")}</h2>
        <Subtabs
          tabs={[
            { id: "storage", label: t("sub.storage") },
            { id: "open", label: t("sub.openFiles") },
            { id: "files", label: t("sub.files") },
            { id: "proc", label: t("sub.processes") },
          ]}
          active={sub}
          onChange={setSub}
        />
        {sub === "storage" && <Storage s={s} history={history} />}
        {sub === "open" && <OpenFiles s={s} />}
        {sub === "files" &&
          (!s.etw ? (
            <AdminNotice text={t("notice.etwDisk")} />
          ) : (
            <DataTable
              exportName="disk-files"
              data={fileRows}
              columns={fileColumns}
              rowTarget={(r) => ({ pid: r.pid, name: r.name, exe: "" })}
              getRowId={(r) => String(r.pid)}
            />
          ))}
        {sub === "proc" && (
          <DataTable
            exportName="disk-processes"
            data={procRows}
            columns={procColumns}
            filter={{ placeholder: t("filter.processes"), fn: nameOrPid }}
            rowTarget={(r) => ({ pid: r.pid, name: r.name, exe: r.exe })}
            getRowId={(r) => String(r.pid)}
          />
        )}
      </div>
    </div>
  );
}
