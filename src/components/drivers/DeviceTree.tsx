import { useMemo, type MouseEvent } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable } from "@/components/tables/DataTable";
import { ServiceBadge } from "@/components/tables/ServiceBadge";
import { useI18n } from "@/lib/i18n";
import type { DeviceInfo, DriverInfo } from "@/lib/types";

// One row per device class (the branch) and per device under it.
interface DevRow {
  id: string;
  parent: string | null;
  kind: "class" | "device";
  name: string;
  count: number;
  service: string;
  driver?: DriverInfo;
  company: string;
  problem: number;
  path: string;
}

const HIDDEN = ["service", "path"];
const TREE = { parentId: (r: DevRow) => r.parent, collapsed: true };

const devFilter = (r: DevRow, q: string) =>
  r.name.toLowerCase().includes(q) ||
  r.service.toLowerCase().includes(q) ||
  r.company.toLowerCase().includes(q) ||
  (r.driver?.display.toLowerCase().includes(q) ?? false);

// Device Manager's view: devices under their class, each with the driver
// service it runs on. Classes start collapsed; filtering flattens the tree.
export function DeviceTree({
  devices,
  drivers,
  onDriverMenu,
}: {
  devices: DeviceInfo[];
  drivers: DriverInfo[];
  onDriverMenu: (d: DriverInfo, e: MouseEvent) => void;
}) {
  const { t } = useI18n();

  const rows = useMemo<DevRow[]>(() => {
    const byService = new Map(drivers.filter((d) => d.service).map((d) => [d.name.toLowerCase(), d]));
    const classes = new Map<string, number>();
    const out: DevRow[] = [];
    for (const d of devices) {
      const cls = d.class || t("dev.otherClass");
      classes.set(cls, (classes.get(cls) ?? 0) + 1);
      const driver = byService.get(d.service.toLowerCase());
      out.push({
        id: `d:${d.id}`,
        parent: `c:${cls}`,
        kind: "device",
        name: d.name || d.id,
        count: 0,
        service: d.service,
        driver,
        company: driver?.company || d.manufacturer,
        problem: d.problem,
        path: driver?.path ?? "",
      });
    }
    for (const [cls, n] of classes) {
      out.push({
        id: `c:${cls}`,
        parent: null,
        kind: "class",
        name: cls,
        count: n,
        service: "",
        company: "",
        problem: 0,
        path: "",
      });
    }
    return out;
  }, [devices, drivers, t]);

  const columns = useMemo<ColumnDef<DevRow, any>[]>(
    () => [
      {
        accessorKey: "name",
        header: t("dev.device"),
        enableHiding: false,
        cell: ({ row }) => {
          const r = row.original;
          if (r.kind === "class") {
            return (
              <span className="dev-class">
                {r.name}
                <span className="tree-count">{r.count}</span>
              </span>
            );
          }
          return (
            <span title={r.id.slice(2)}>
              {r.name}
              {r.problem === 22 ? (
                <span className="badge badge-stop ml-2">{t("dev.disabled")}</span>
              ) : r.problem ? (
                <span className="badge badge-other ml-2">{t("dev.problem", { n: r.problem })}</span>
              ) : null}
            </span>
          );
        },
      },
      {
        id: "driver",
        accessorFn: (r) => r.driver?.display || r.service,
        header: t("dev.driver"),
      },
      { accessorKey: "service", header: t("col.service") },
      {
        id: "state",
        accessorFn: (r) => (r.driver ? (r.driver.loaded ? "loaded" : r.driver.state) : ""),
        header: t("col.state"),
        cell: ({ row }) => {
          const d = row.original.driver;
          if (!d) return "";
          return d.loaded ? (
            <span className="badge badge-run">{t("drv.loaded")}</span>
          ) : (
            <ServiceBadge state={d.state} />
          );
        },
      },
      { accessorKey: "company", header: t("col.company") },
      {
        accessorKey: "path",
        header: t("col.path"),
        meta: { path: true },
        cell: ({ row }) => <span title={row.original.path}>{row.original.path}</span>,
      },
    ],
    [t],
  );

  return (
    <DataTable
      exportName="devices"
      data={rows}
      columns={columns}
      initialSorting={[{ id: "name", desc: false }]}
      filter={{ placeholder: t("filter.devices"), fn: devFilter }}
      getRowId={(r) => r.id}
      tree={TREE}
      columnsKey="devices"
      hiddenByDefault={HIDDEN}
      rowClass={(r) => (r.kind === "class" ? "row-class" : undefined)}
      onRowMenu={(r, e) => (r.driver ? onDriverMenu(r.driver, e) : e.preventDefault())}
    />
  );
}
