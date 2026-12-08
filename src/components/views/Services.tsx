import { useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { MetricCard } from "@/components/cards/MetricCard";
import { DataTable } from "@/components/tables/DataTable";
import { Segmented } from "@/components/layout/Segmented";
import { SERVICE_HIDDEN, serviceColumns } from "@/components/services/serviceColumns";
import { useServiceMenu } from "@/components/services/ServiceMenu";
import { heat } from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { svcFilter } from "@/lib/filters";
import type { ServiceSnapshot } from "@/lib/types";
import type { ViewProps } from "./props";

// service row enriched with its process's CPU (shared hosts count once per service)
interface SvcRow extends ServiceSnapshot {
  cpu: number;
}

type Show = "all" | "running" | "stopped" | "disabled";

const isAuto = (s: ServiceSnapshot) => s.start_type === "auto" || s.start_type === "delayed";

// Services section: what runs, what should run and doesn't, and the controls.
export function Services({ snapshot: s }: ViewProps) {
  const { t } = useI18n();
  const [show, setShow] = useState<Show>("all");
  const menu = useServiceMenu();

  const rows = useMemo<SvcRow[]>(() => {
    const cpuByPid = new Map(s.processes.map((p) => [p.pid, p.cpu]));
    return s.services.map((v) => ({ ...v, cpu: v.pid ? (cpuByPid.get(v.pid) ?? 0) : 0 }));
  }, [s.services, s.processes]);

  const running = rows.filter((r) => r.state === "running");
  // automatic but not running: the first place to look when something's off
  // (some stop on purpose once their work is done, so it's a hint, not an error)
  const autoStopped = rows.filter((r) => isAuto(r) && r.state === "stopped");
  const disabled = rows.filter((r) => r.start_type === "disabled");
  const busiest = running.reduce<SvcRow | null>((m, r) => (!m || r.cpu > m.cpu ? r : m), null);
  const names = (list: SvcRow[]) =>
    list
      .slice(0, 3)
      .map((r) => r.display || r.name)
      .join(", ") + (list.length > 3 ? "…" : "");

  const shown = useMemo(() => {
    switch (show) {
      case "running":
        return rows.filter((r) => r.state === "running");
      case "stopped":
        return rows.filter((r) => r.state === "stopped");
      case "disabled":
        return rows.filter((r) => r.start_type === "disabled");
      default:
        return rows;
    }
  }, [rows, show]);

  const columns = useMemo<ColumnDef<SvcRow, any>[]>(
    () => [
      ...serviceColumns<SvcRow>(t),
      {
        accessorKey: "cpu",
        header: t("col.cpuPct"),
        sortDescFirst: true,
        meta: { num: true, cellStyle: (r) => (r.pid ? heat(r.cpu / 100) : undefined) },
        cell: ({ row }) => (row.original.pid ? row.original.cpu.toFixed(1) : ""),
      },
    ],
    [t],
  );

  return (
    <div className="split">
      <aside className="split-aside">
        <h2 className="sr-only">{t("sec.summary")}</h2>
        <div className="cards stacked">
          <MetricCard
            title={t("svc.card.running")}
            value={`${running.length} / ${rows.length}`}
            detail={t("svc.card.runningDetail")}
          />
          <MetricCard
            title={t("svc.card.autoStopped")}
            value={`${autoStopped.length}`}
            detail={autoStopped.length ? names(autoStopped) : t("svc.card.autoStoppedNone")}
          />
          <MetricCard
            title={t("svc.card.disabled")}
            value={`${disabled.length}`}
            detail={t("svc.card.disabledDetail")}
          />
          <MetricCard
            title={t("svc.card.busiest")}
            value={busiest && busiest.cpu > 0 ? `${busiest.cpu.toFixed(1)}%` : "—"}
            detail={busiest && busiest.cpu > 0 ? busiest.display || busiest.name : t("svc.card.busiestNone")}
          />
        </div>
      </aside>
      <div className="split-main">
        <div className="section-head end">
          <h2 className="sr-only">{t("tab.services")}</h2>
          <Segmented<Show>
            label={t("svc.show")}
            value={show}
            onChange={setShow}
            options={[
              { id: "all", label: t("svc.show.all") },
              { id: "running", label: t("svc.show.running") },
              { id: "stopped", label: t("svc.show.stopped") },
              { id: "disabled", label: t("svc.show.disabled") },
            ]}
          />
        </div>
        <DataTable
          exportName="services"
          data={shown}
          columns={columns}
          initialSorting={[{ id: "name", desc: false }]}
          filter={{ placeholder: t("filter.services"), fn: svcFilter }}
          getRowId={(r) => r.name}
          columnsKey="services"
          hiddenByDefault={SERVICE_HIDDEN}
          onRowMenu={menu.open}
        />
      </div>
      {menu.menu}
    </div>
  );
}
