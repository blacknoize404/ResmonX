import { useCallback, useEffect, useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { RefreshCwIcon } from "lucide-react";
import { MetricCard } from "@/components/cards/MetricCard";
import { Segmented } from "@/components/layout/Segmented";
import { DataTable } from "@/components/tables/DataTable";
import { ProcIcon } from "@/components/tables/ProcIcon";
import { Button } from "@/components/ui/button";
import {
  isMachine,
  isWindowsTask,
  itemLabel,
  useStartupActions,
  useStartupMenu,
} from "@/components/startup/StartupMenu";
import { useI18n, type MsgKey } from "@/lib/i18n";
import { listStartup } from "@/lib/tauri";
import { CardsSkeleton, TableSkeleton } from "@/components/ui/skeleton";
import type { StartupItem, StartupSource } from "@/lib/types";

type Show = "all" | "enabled" | "disabled";

const SOURCE_KEYS: Record<StartupSource, MsgKey> = {
  run_user: "startup.src.runUser",
  run_machine: "startup.src.runMachine",
  run_machine32: "startup.src.runMachine32",
  folder_user: "startup.src.folderUser",
  folder_machine: "startup.src.folderMachine",
  task: "startup.src.task",
};

// "Scheduled task (at sign-in)": tasks say which trigger starts them
function sourceLabel(r: StartupItem, t: (k: MsgKey) => string): string {
  if (r.source !== "task") return t(SOURCE_KEYS[r.source]);
  return `${t("startup.src.task")} (${t(r.trigger === "boot" ? "startup.trigger.boot" : "startup.trigger.logon")})`;
}

const HIDDEN = ["command", "location", "disabled_at"];

const startupFilter = (r: StartupItem, q: string) =>
  itemLabel(r).toLowerCase().includes(q) ||
  r.name.toLowerCase().includes(q) ||
  r.company.toLowerCase().includes(q) ||
  r.command.toLowerCase().includes(q);

// Startup section: what Windows opens at sign-in (Run keys and Startup
// folders), with the same on/off switch Task Manager uses.
export function Startup() {
  const { t } = useI18n();
  const [items, setItems] = useState<StartupItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState<Show>("all");
  // Windows' own sign-in tasks (\Microsoft\…) are many and rarely worth touching
  const [windowsTasks, setWindowsTasks] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      setItems(await listStartup());
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const run = useStartupActions(load);
  const menu = useStartupMenu(run);

  const rows = useMemo(
    () => (items ?? []).filter((r) => windowsTasks || !isWindowsTask(r)),
    [items, windowsTasks],
  );
  const enabled = rows.filter((r) => r.enabled);
  // entries whose program is gone: Windows tries and fails at every sign-in
  const missing = rows.filter((r) => !r.exists);
  const machine = rows.filter(isMachine);
  const names = (list: StartupItem[]) =>
    list.slice(0, 3).map(itemLabel).join(", ") + (list.length > 3 ? "…" : "");

  const shown = useMemo(
    () => (show === "all" ? rows : rows.filter((r) => r.enabled === (show === "enabled"))),
    [rows, show],
  );

  const columns = useMemo<ColumnDef<StartupItem, any>[]>(
    () => [
      {
        id: "name",
        accessorFn: itemLabel,
        header: t("col.displayName"),
        enableHiding: false,
        cell: ({ row }) => (
          <span className="pname" title={row.original.name}>
            <ProcIcon exe={row.original.exists ? row.original.target : ""} />
            <span className="pname-text">{itemLabel(row.original)}</span>
            {!row.original.exists && <span className="badge badge-other ml-2">{t("startup.missing")}</span>}
          </span>
        ),
      },
      { accessorKey: "company", header: t("startup.publisher") },
      {
        accessorKey: "enabled",
        header: t("col.state"),
        cell: ({ row }) => (
          <span className={`badge ${row.original.enabled ? "badge-run" : "badge-stop"}`}>
            {t(row.original.enabled ? "startup.on" : "startup.off")}
          </span>
        ),
      },
      {
        id: "source",
        header: t("startup.source"),
        accessorFn: (r) => sourceLabel(r, t),
        cell: ({ row }) => sourceLabel(row.original, t),
      },
      {
        accessorKey: "disabled_at",
        header: t("startup.disabledAt"),
        sortDescFirst: true,
        meta: { csv: (r) => (r.disabled_at ? new Date(r.disabled_at * 1000).toLocaleString() : "") },
        cell: ({ row }) =>
          row.original.disabled_at ? new Date(row.original.disabled_at * 1000).toLocaleDateString() : "",
      },
      {
        accessorKey: "command",
        header: t("startup.command"),
        meta: { path: true },
        cell: ({ row }) => <span title={row.original.command}>{row.original.command}</span>,
      },
      {
        accessorKey: "location",
        header: t("startup.location"),
        meta: { path: true },
        cell: ({ row }) => <span title={row.original.location}>{row.original.location}</span>,
      },
      {
        id: "actions",
        header: "",
        enableSorting: false,
        enableHiding: false,
        cell: ({ row }) => (
          <span className="row-actions">
            <Button
              variant="outline"
              size="xs"
              onClick={() => void run(row.original, row.original.enabled ? "disable" : "enable")}
            >
              {t(row.original.enabled ? "startup.disable" : "startup.enable")}
            </Button>
          </span>
        ),
      },
    ],
    [run, t],
  );

  return (
    <div className="split">
      <aside className="split-aside">
        <h2 className="sr-only">{t("sec.summary")}</h2>
        {items === null && !error ? (
          <CardsSkeleton n={3} />
        ) : (
          <div className="cards stacked">
            <MetricCard
              title={t("startup.card.enabled")}
              value={items ? `${enabled.length} / ${rows.length}` : "—"}
              detail={t("startup.card.enabledDetail")}
            />
            <MetricCard
              title={t("startup.card.missing")}
              value={items ? `${missing.length}` : "—"}
              detail={missing.length ? names(missing) : t("startup.card.missingNone")}
            />
            <MetricCard
              title={t("startup.card.machine")}
              value={items ? `${machine.length}` : "—"}
              detail={t("startup.card.machineDetail")}
            />
          </div>
        )}
      </aside>
      <div className="split-main">
        <div className="section-head end">
          <h2 className="sr-only">{t("tab.startup")}</h2>
          <Segmented<Show>
            label={t("startup.show")}
            value={show}
            onChange={setShow}
            options={[
              { id: "all", label: t("startup.show.all") },
              { id: "enabled", label: t("startup.show.enabled") },
              { id: "disabled", label: t("startup.show.disabled") },
            ]}
          />
          <label className="task-admin">
            <input
              type="checkbox"
              className="opt-switch"
              checked={windowsTasks}
              onChange={(e) => setWindowsTasks(e.target.checked)}
            />
            {t("startup.windowsTasks")}
          </label>
          <Button variant="outline" size="xs" onClick={() => void load()} disabled={busy}>
            <RefreshCwIcon className={busy ? "animate-spin" : undefined} />
            {t("files.refresh")}
          </Button>
        </div>
        {error ? (
          <div className="notice">{t("startup.error", { e: error })}</div>
        ) : items === null ? (
          <TableSkeleton cols={6} rows={14} />
        ) : (
          <DataTable
            exportName="startup"
            data={shown}
            columns={columns}
            initialSorting={[{ id: "name", desc: false }]}
            filter={{ placeholder: t("filter.startup"), fn: startupFilter }}
            getRowId={(r) => r.id}
            columnsKey="startup"
            hiddenByDefault={HIDDEN}
            onRowMenu={menu.open}
          />
        )}
      </div>
      {menu.menu}
    </div>
  );
}
