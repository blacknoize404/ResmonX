import { useCallback, useEffect, useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { RefreshCwIcon } from "lucide-react";
import { MetricCard } from "@/components/cards/MetricCard";
import { AdminNotice } from "@/components/layout/AdminButton";
import { Segmented } from "@/components/layout/Segmented";
import { START_TYPES, useServiceMenu } from "@/components/services/ServiceMenu";
import { DataTable } from "@/components/tables/DataTable";
import { ServiceBadge } from "@/components/tables/ServiceBadge";
import { Button } from "@/components/ui/button";
import { useAdmin } from "@/lib/admin";
import { useI18n, type MsgKey } from "@/lib/i18n";
import { listDevices, listDrivers } from "@/lib/tauri";
import { DeviceTree } from "@/components/drivers/DeviceTree";
import { CardsSkeleton, TableSkeleton } from "@/components/ui/skeleton";
import type { DeviceInfo, DriverInfo } from "@/lib/types";

type Show = "all" | "loaded" | "thirdParty" | "stopped";

const HIDDEN = ["name", "kind", "base", "path"];

// anything not published by Microsoft: where problem drivers usually come from
const thirdParty = (d: DriverInfo) => !/microsoft/i.test(d.company);

const label = (d: DriverInfo) => d.display || d.name;

const driverFilter = (d: DriverInfo, q: string) =>
  d.name.toLowerCase().includes(q) ||
  d.display.toLowerCase().includes(q) ||
  d.description.toLowerCase().includes(q) ||
  d.company.toLowerCase().includes(q) ||
  d.path.toLowerCase().includes(q);

const KIND_KEYS: Record<string, MsgKey> = {
  kernel: "drv.kind.kernel",
  filesystem: "drv.kind.fs",
};

// Drivers section: every kernel driver Windows knows, which ones are loaded,
// who made them, and the start / stop / start type controls of their service.
export function Drivers() {
  const { t } = useI18n();
  const { elevated } = useAdmin();
  const [items, setItems] = useState<DriverInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState<Show>("loaded");
  const [view, setView] = useState<"list" | "devices">("list");
  const [devices, setDevices] = useState<DeviceInfo[] | null>(null);

  // both at once; each part shows as soon as it arrives
  const load = useCallback(async () => {
    setBusy(true);
    const devs = listDevices()
      .then(setDevices)
      .catch(() => setDevices([]));
    try {
      setItems(await listDrivers());
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      await devs;
      setBusy(false);
    }
  }, []);
  // reload when admin mode arrives: the helper sees what the window can't
  useEffect(() => void load(), [load, elevated]);

  // a driver takes a moment to load or unload after the SCM call returns
  const menu = useServiceMenu({
    driver: true,
    onDone: () => setTimeout(() => void load(), 800),
  });

  const rows = items ?? [];
  const loaded = rows.filter((d) => d.loaded);
  const third = loaded.filter(thirdParty);
  const missing = rows.filter((d) => !d.exists && d.start_type !== "disabled");
  const names = (list: DriverInfo[]) => list.slice(0, 3).map(label).join(", ") + (list.length > 3 ? "…" : "");

  const shown = useMemo(() => {
    switch (show) {
      case "loaded":
        return rows.filter((d) => d.loaded);
      case "thirdParty":
        return rows.filter(thirdParty);
      case "stopped":
        return rows.filter((d) => !d.loaded);
      default:
        return rows;
    }
  }, [rows, show]);

  const columns = useMemo<ColumnDef<DriverInfo, any>[]>(() => {
    const startKeys: Record<string, MsgKey> = {
      ...Object.fromEntries(START_TYPES.map((s) => [s.id, s.key])),
      boot: "svc.start.boot",
      system: "svc.start.system",
    };
    return [
      {
        id: "display",
        accessorFn: label,
        header: t("col.displayName"),
        enableHiding: false,
        cell: ({ row }) => (
          <span title={row.original.name}>
            {label(row.original)}
            {!row.original.exists && <span className="badge badge-other ml-2">{t("startup.missing")}</span>}
          </span>
        ),
      },
      { accessorKey: "name", header: t("col.service") },
      {
        accessorKey: "description",
        header: t("col.description"),
        meta: { path: true },
        cell: ({ row }) => <span title={row.original.description}>{row.original.description}</span>,
      },
      { accessorKey: "company", header: t("col.company") },
      {
        id: "state",
        accessorFn: (d) => (d.loaded ? "loaded" : d.state),
        header: t("col.state"),
        cell: ({ row }) =>
          row.original.loaded ? (
            <span className="badge badge-run">{t("drv.loaded")}</span>
          ) : (
            <ServiceBadge state={row.original.state} />
          ),
      },
      {
        accessorKey: "start_type",
        header: t("svc.startType"),
        cell: ({ row }) => {
          const k = startKeys[row.original.start_type];
          return k ? t(k) : row.original.start_type;
        },
      },
      {
        accessorKey: "kind",
        header: t("drv.kind"),
        cell: ({ row }) => (KIND_KEYS[row.original.kind] ? t(KIND_KEYS[row.original.kind]) : ""),
      },
      {
        accessorKey: "base",
        header: t("drv.base"),
        meta: {
          num: true,
          csv: (d) => (d.base ? "0x" + d.base.toString(16) : ""),
        },
        cell: ({ row }) => (row.original.base ? "0x" + row.original.base.toString(16).toUpperCase() : ""),
      },
      {
        accessorKey: "path",
        header: t("col.path"),
        meta: { path: true },
        cell: ({ row }) => <span title={row.original.path}>{row.original.path}</span>,
      },
    ];
  }, [t]);

  return (
    <div className="split">
      <aside className="split-aside">
        <h2 className="sr-only">{t("sec.summary")}</h2>
        {items === null && !error ? (
          <CardsSkeleton n={3} />
        ) : (
          <div className="cards stacked">
            <MetricCard
              title={t("drv.card.loaded")}
              value={items ? `${loaded.length}` : "—"}
              detail={t("drv.card.loadedDetail", { n: rows.length })}
            />
            <MetricCard
              title={t("drv.card.third")}
              value={items ? `${third.length}` : "—"}
              detail={third.length ? names(third) : t("drv.card.thirdNone")}
            />
            <MetricCard
              title={t("drv.card.missing")}
              value={items ? `${missing.length}` : "—"}
              detail={missing.length ? names(missing) : t("drv.card.missingNone")}
            />
          </div>
        )}
      </aside>
      <div className="split-main">
        <div className="section-head end">
          <h2 className="sr-only">{t("tab.drivers")}</h2>
          <Segmented
            label={t("drv.view")}
            value={view}
            onChange={setView}
            options={[
              { id: "list", label: t("drv.view.list") },
              { id: "devices", label: t("drv.view.devices") },
            ]}
          />
          {view === "list" && (
            <Segmented<Show>
              label={t("drv.show")}
              value={show}
              onChange={setShow}
              options={[
                { id: "loaded", label: t("drv.show.loaded") },
                { id: "thirdParty", label: t("drv.show.third") },
                { id: "stopped", label: t("drv.show.stopped") },
                { id: "all", label: t("svc.show.all") },
              ]}
            />
          )}
          <Button variant="outline" size="xs" onClick={() => void load()} disabled={busy}>
            <RefreshCwIcon className={busy ? "animate-spin" : undefined} />
            {t("files.refresh")}
          </Button>
        </div>
        {elevated === false && <AdminNotice text={t("drv.needAdmin")} />}
        {error ? (
          <div className="notice">{t("drv.error", { e: error })}</div>
        ) : items === null || (view === "devices" && devices === null) ? (
          <TableSkeleton cols={6} rows={14} />
        ) : view === "devices" ? (
          <DeviceTree devices={devices ?? []} drivers={items} onDriverMenu={menu.open} />
        ) : (
          <DataTable
            exportName="drivers"
            data={shown}
            columns={columns}
            initialSorting={[{ id: "display", desc: false }]}
            filter={{ placeholder: t("filter.drivers"), fn: driverFilter }}
            getRowId={(d) => (d.service ? d.name : `img:${d.path}`)}
            columnsKey="drivers"
            hiddenByDefault={HIDDEN}
            onRowMenu={(d, e) => (d.service ? menu.open(d, e) : e.preventDefault())}
          />
        )}
      </div>
      {menu.menu}
    </div>
  );
}
