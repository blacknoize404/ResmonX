import { useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { MetricCard } from "@/components/cards/MetricCard";
import { Sparkline } from "@/components/cards/Sparkline";
import { DataTable } from "@/components/tables/DataTable";
import { ProcIcon } from "@/components/tables/ProcIcon";
import { Subtabs } from "@/components/layout/Subtabs";
import { fmtBytes, heat } from "@/lib/format";
import { mainGpuIndex } from "@/lib/gpu";
import { useI18n } from "@/lib/i18n";
import { nameOrPid } from "@/lib/filters";
import type { GpuProcess } from "@/lib/types";
import type { ViewProps } from "./props";

interface GpuRow extends GpuProcess {
  exe: string;
}

export function Gpu({ snapshot: s, history }: ViewProps) {
  const { t } = useI18n();
  // adapter picked by the user; defaults to the main (dedicated) GPU
  const [picked, setPicked] = useState<string | null>(null);
  const idx = picked !== null && s.gpus[Number(picked)] ? Number(picked) : mainGpuIndex(s);
  const g = s.gpus[idx] ?? null;

  const exeByPid = useMemo(() => new Map(s.processes.map((p) => [p.pid, p.exe])), [s.processes]);
  const rows = useMemo<GpuRow[]>(
    () => (g ? g.processes.map((p) => ({ ...p, exe: exeByPid.get(p.pid) ?? "" })) : []),
    [g, exeByPid],
  );
  const maxDed = Math.max(1, ...rows.map((p) => p.dedicated));
  const maxSh = Math.max(1, ...rows.map((p) => p.shared));

  const columns = useMemo<ColumnDef<GpuRow, any>[]>(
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
        accessorKey: "utilization",
        header: "GPU %",
        sortDescFirst: true,
        meta: { num: true, cellStyle: (r) => heat(r.utilization / 100) },
        cell: ({ row }) => row.original.utilization.toFixed(1),
      },
      {
        accessorKey: "dedicated",
        header: t("gpu.dedicatedMem"),
        sortDescFirst: true,
        meta: { num: true, cellStyle: (r) => heat(r.dedicated / maxDed) },
        cell: ({ row }) => fmtBytes(row.original.dedicated),
      },
      {
        accessorKey: "shared",
        header: t("gpu.sharedMem"),
        sortDescFirst: true,
        meta: { num: true, cellStyle: (r) => heat(r.shared / maxSh) },
        cell: ({ row }) => fmtBytes(row.original.shared),
      },
    ],
    [maxDed, maxSh, t],
  );

  const engines = g?.engines.map(([k, v]) => `${k} ${v.toFixed(0)}%`).join(" · ");

  return (
    <div className="split">
      <aside className="split-aside">
        <h2 className="sr-only">{t("sec.summary")}</h2>
        <div className="cards stacked">
          {g ? (
            <>
              <MetricCard
                title={t("col.usage")}
                value={`${g.utilization.toFixed(0)}%`}
                detail={engines || g.name}
              >
                <Sparkline values={history.gpus[idx] ?? []} max={100} />
              </MetricCard>
              {g.dedicated_total > 0 && (
                <MetricCard
                  title={t("gpu.dedicatedMem")}
                  value={`${fmtBytes(g.dedicated_used)} / ${fmtBytes(g.dedicated_total)}`}
                  detail=""
                />
              )}
              <MetricCard
                title={t("gpu.sharedMem")}
                value={`${fmtBytes(g.shared_used)} / ${fmtBytes(g.shared_total)}`}
                detail={t("gpu.sharedHint")}
              />
              {g.clock_core != null && (
                <MetricCard
                  title={t("card.clockCore")}
                  value={`${g.clock_core} MHz`}
                  detail={t("card.clockCore.detail", {
                    v: g.clock_core_max ?? 0,
                    p: g.pstate ?? "",
                  })}
                />
              )}
              {g.clock_mem != null && (
                <MetricCard
                  title={t("card.clockMem")}
                  value={`${g.clock_mem} MHz`}
                  detail={t("card.clockMem.detail", { v: g.clock_mem_max ?? 0 })}
                />
              )}
              {g.temp != null && (
                <MetricCard
                  title={t("card.temp")}
                  value={`${g.temp}°C`}
                  detail={g.power_w != null ? `${g.power_w.toFixed(1)} W` : ""}
                />
              )}
            </>
          ) : (
            <MetricCard title="GPU" value={t("gpu.na")} detail={t("gpu.naDetail")} />
          )}
        </div>
      </aside>
      <div className="split-main">
        {s.gpus.length > 1 && (
          <Subtabs
            tabs={s.gpus.map((x, i) => ({
              id: String(i),
              label: `${x.name} · ${t(x.integrated ? "gpu.integrated" : "gpu.dedicated")}`,
            }))}
            active={String(idx)}
            onChange={setPicked}
          />
        )}
        <h2 className="section-title first">{t("sec.gpuProcs")}</h2>
        <DataTable
          exportName="gpu"
          data={rows}
          columns={columns}
          initialSorting={[{ id: "utilization", desc: true }]}
          filter={{ placeholder: t("filter.processes"), fn: nameOrPid }}
          rowTarget={(r) => ({ pid: r.pid, name: r.name, exe: r.exe })}
          getRowId={(r) => String(r.pid)}
        />
      </div>
    </div>
  );
}
