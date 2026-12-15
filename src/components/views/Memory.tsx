import { useMemo } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { MemCard } from "@/components/cards/resourceCards";
import { MetricCard } from "@/components/cards/MetricCard";
import { Donut } from "@/components/cards/Donut";
import { DataTable } from "@/components/tables/DataTable";
import { ProcIcon } from "@/components/tables/ProcIcon";
import { fmtBytes, heat } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { nameOrPid } from "@/lib/filters";
import type { ProcessSnapshot } from "@/lib/types";
import type { ViewProps } from "./props";
import { Sparkline } from "@/components/cards/Sparkline";

export function Memory({ snapshot: s, history }: ViewProps) {
  const { t } = useI18n();
  const m = s.memory;
  // prefer live counters when present, else fall back to used/total split
  const counters = m.standby + m.modified + m.free > 0;
  const used = counters ? Math.max(m.total - m.standby - m.modified - m.free, 0) : m.used;
  const standby = counters ? m.standby : 0;
  const modified = counters ? m.modified : 0;
  const free = counters ? m.free : m.total - m.used;
  const usedPct = m.total > 0 ? (used / m.total) * 100 : 0;

  // warm oranges = in use; cool blues = available
  const segs = [
    { label: t("donut.used"), value: used, color: "#e8843c" },
    { label: t("donut.modified"), value: modified, color: "#b3632a" },
    { label: t("donut.standby"), value: standby, color: "#6d8db3" },
    { label: t("donut.free"), value: free, color: "#33445a" },
  ];

  const maxMem = Math.max(1, ...s.processes.map((p) => p.memory));

  const columns = useMemo<ColumnDef<ProcessSnapshot, any>[]>(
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
        accessorKey: "memory",
        header: t("col.memory"),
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
    ],
    [maxMem, t],
  );

  return (
    <div className="split">
      <aside className="split-aside">
        <h2 className="sr-only">{t("sec.summary")}</h2>
        <div className="cards stacked">
          <MemCard s={s} history={history} />
          <MetricCard
            title={t("card.kernel.title")}
            value={fmtBytes(s.kernel.nonpaged_pool)}
            detail={t("card.kernel.detail", { paged: fmtBytes(s.kernel.paged_pool), handles: s.kernel.handles.toLocaleString() })}
          >
            <Sparkline values={history.nonpaged} max={Math.max(...history.nonpaged, 1)} />
          </MetricCard>
          <MetricCard
            title={t("card.standby.title")}
            value={fmtBytes(standby)}
            detail={t("card.standby.detail", { v: fmtBytes(modified) })}
          />
        </div>
        <Donut
          segments={segs}
          total={m.total}
          centerPct={usedPct}
          centerCaption={t("donut.caption")}
        />
      </aside>
      <div className="split-main">
        <h2 className="section-title first">{t("tab.processes")}</h2>
        <DataTable
          exportName="memory"
          data={s.processes}
          columns={columns}
          initialSorting={[{ id: "memory", desc: true }]}
          filter={{ placeholder: t("filter.processes"), fn: nameOrPid }}
          rowTarget={(r) => ({ pid: r.pid, name: r.name, exe: r.exe })}
          getRowId={(r) => String(r.pid)}
        />
      </div>
    </div>
  );
}
