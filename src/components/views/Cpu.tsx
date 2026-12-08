import { useMemo } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { CpuCard } from "@/components/cards/resourceCards";
import { MetricCard } from "@/components/cards/MetricCard";
import { CoreGrid } from "@/components/cards/CoreGrid";
import { DataTable } from "@/components/tables/DataTable";
import { ProcIcon } from "@/components/tables/ProcIcon";
import { heat } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { updateSettings, useSettings } from "@/lib/settings";
import { Segmented } from "@/components/layout/Segmented";
import { nameOrPid } from "@/lib/filters";
import type { ProcessSnapshot } from "@/lib/types";
import type { ViewProps } from "./props";

export function Cpu({ snapshot: s, history }: ViewProps) {
  const { t } = useI18n();
  const { coreView } = useSettings();

  const totalThreads = s.processes.reduce((a, p) => a + p.threads, 0);

  const procColumns = useMemo<ColumnDef<ProcessSnapshot, any>[]>(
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
      { accessorKey: "threads", header: t("col.threads"), sortDescFirst: true, meta: { num: true } },
      {
        accessorKey: "cpu",
        header: t("col.cpuPct"),
        sortDescFirst: true,
        meta: { num: true, cellStyle: (r) => heat(r.cpu / 100) },
        cell: ({ row }) => row.original.cpu.toFixed(1),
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
          <MetricCard
            title={t("card.freq.title")}
            value={`${(s.cpu.freq_mhz / 1000).toFixed(2)} GHz`}
            detail={t("card.freq.detail", { ghz: (s.cpu.base_mhz / 1000).toFixed(2) })}
          />
          <MetricCard
            title={t("tab.processes")}
            value={`${s.processes.length}`}
            detail={t("card.procs.detail", { threads: totalThreads, cores: s.cpu.cores })}
          />
        </div>
      </aside>
      <div className="split-main">
        <div className="section-head">
          <h2 className="section-title first">{t("sec.cores")}</h2>
          <Segmented
            label={t("cpu.coreView")}
            value={coreView}
            onChange={(v) => updateSettings({ coreView: v })}
            options={[
              { id: "bars", label: t("cpu.viewBars") },
              { id: "graphs", label: t("cpu.viewGraphs") },
            ]}
          />
        </div>
        <CoreGrid perCore={s.cpu.per_core} history={history.cores} mode={coreView} />
        <h2 className="sr-only">{t("sub.processes")}</h2>
        <DataTable
          exportName="cpu"
          data={s.processes}
          columns={procColumns}
          initialSorting={[{ id: "cpu", desc: true }]}
          filter={{ placeholder: t("filter.processes"), fn: nameOrPid }}
          rowTarget={(r) => ({ pid: r.pid, name: r.name, exe: r.exe })}
          getRowId={(r) => String(r.pid)}
        />
      </div>
    </div>
  );
}
