import type { ColumnDef } from "@tanstack/react-table";
import { ServiceBadge } from "@/components/tables/ServiceBadge";
import type { MsgKey, TFn } from "@/lib/i18n";
import type { ServiceSnapshot } from "@/lib/types";
import { START_TYPES } from "./ServiceMenu";

// Columns the "Columns" picker offers but the services tables start without.
export const SERVICE_HIDDEN = ["description", "path"];

/** Service table columns shared by Overview and CPU (which appends CPU %). */
export function serviceColumns<T extends ServiceSnapshot>(t: TFn): ColumnDef<T, any>[] {
  // the editable types, plus the two only drivers use
  const keys: Record<string, MsgKey> = {
    ...Object.fromEntries(START_TYPES.map((s) => [s.id, s.key])),
    boot: "svc.start.boot",
    system: "svc.start.system",
  };
  const startLabel = (id: string) => (keys[id] ? t(keys[id]) : id);
  return [
    { accessorKey: "name", header: t("col.service"), enableHiding: false },
    { accessorKey: "display", header: t("col.displayName") },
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
    {
      accessorKey: "start_type",
      header: t("svc.startType"),
      cell: ({ row }) => startLabel(row.original.start_type),
    },
    {
      accessorKey: "description",
      header: t("col.description"),
      meta: { path: true },
      cell: ({ row }) => <span title={row.original.description}>{row.original.description}</span>,
    },
    {
      accessorKey: "path",
      header: t("col.path"),
      meta: { path: true },
      cell: ({ row }) => <span title={row.original.path}>{row.original.path}</span>,
    },
  ];
}
