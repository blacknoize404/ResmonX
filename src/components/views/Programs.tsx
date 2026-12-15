import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { RefreshCwIcon } from "lucide-react";
import { toast } from "sonner";
import { MetricCard } from "@/components/cards/MetricCard";
import { DataTable } from "@/components/tables/DataTable";
import { ProcIcon } from "@/components/tables/ProcIcon";
import { Button } from "@/components/ui/button";
import { CardsSkeleton, TableSkeleton } from "@/components/ui/skeleton";
import { useConfirm } from "@/components/process/ConfirmProvider";
import { Item, PANEL, Separator, fitMenu } from "@/components/process/menuParts";
import { openFileDetail } from "@/lib/detail";
import { openVirusTotal, searchWeb } from "@/lib/fileActions";
import { fmtBytes } from "@/lib/format";
import { useI18n, type MsgKey } from "@/lib/i18n";
import { listPrograms, openRegistry, revealItemInDir, runUninstaller, writeText } from "@/lib/tauri";
import type { Program } from "@/lib/types";

const SCOPE_KEYS: Record<Program["scope"], MsgKey> = {
  machine: "prog.scope.machine",
  machine32: "prog.scope.machine32",
  user: "prog.scope.user",
};

const HIDDEN = ["location", "uninstall", "key"];

const progFilter = (r: Program, q: string) =>
  r.name.toLowerCase().includes(q) || r.publisher.toLowerCase().includes(q) || r.version.toLowerCase().includes(q);

// file an action on the program looks at: its icon's exe, else the uninstaller
const fileOf = (p: Program) => (/\.exe$/i.test(p.icon) ? p.icon : "");

// Programs section: installed programs from the Uninstall registry keys, with
// their uninstaller, like Windows' "Installed apps" but showing where each comes from.
export function Programs() {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [items, setItems] = useState<Program[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Windows components and updates of other products: hidden, as Windows does
  const [showSystem, setShowSystem] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      setItems(await listPrograms());
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const rows = useMemo(
    () => (items ?? []).filter((p) => showSystem || (!p.system_component && !p.update)),
    [items, showSystem],
  );
  const leftovers = rows.filter((p) => !p.uninstaller_exists);
  const totalSize = rows.reduce((a, p) => a + p.size, 0);
  const recent = rows.filter((p) => p.install_date && Date.now() - Date.parse(p.install_date) < 30 * 86400_000);

  const run = useCallback(
    async (p: Program, action: string) => {
      try {
        switch (action) {
          case "uninstall":
            if (!(await confirm(t("prog.confirmUninstall", { name: p.name })))) return;
            await runUninstaller(p.id, false);
            toast.info(t("prog.uninstallStarted", { name: p.name }));
            break;
          case "modify":
            await runUninstaller(p.id, true);
            break;
          case "reveal":
            await revealItemInDir(p.location);
            break;
          case "registry":
            await openRegistry(p.key);
            break;
          case "details":
            openFileDetail(fileOf(p));
            break;
          case "vt":
            await openVirusTotal(fileOf(p));
            break;
          case "web":
            await searchWeb(p.name, p.publisher);
            break;
          case "copy":
            await writeText(p.name);
            toast.success(t("toast.copied"));
            break;
        }
      } catch (e) {
        if (String(e) !== "cancelled") toast.error(`${t("prog.failed", { name: p.name })}: ${e}`);
      }
    },
    [confirm, t],
  );

  // right-click menu
  const [at, setAt] = useState<{ x: number; y: number; p: Program } | null>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  const ref = useRef<HTMLDivElement>(null);
  const openMenu = useCallback((p: Program, e: ReactMouseEvent) => {
    e.preventDefault();
    setAt({ x: e.clientX, y: e.clientY, p });
  }, []);
  useEffect(() => {
    if (!at) return;
    const close = () => setAt(null);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("click", close);
    document.addEventListener("keydown", onKey);
    document.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("scroll", close, true);
    };
  }, [at]);
  useLayoutEffect(() => {
    if (at && ref.current) setPos(fitMenu(at.x, at.y, ref.current));
  }, [at]);
  const act = (action: string) => {
    const p = at?.p;
    setAt(null);
    if (p) void run(p, action);
  };

  const columns = useMemo<ColumnDef<Program, any>[]>(
    () => [
      {
        accessorKey: "name",
        header: t("col.displayName"),
        enableHiding: false,
        cell: ({ row }) => (
          <span className="pname" title={row.original.name}>
            <ProcIcon exe={fileOf(row.original)} />
            <span className="pname-text">{row.original.name}</span>
            {!row.original.uninstaller_exists && (
              <span className="badge badge-other ml-2">{t("prog.leftover")}</span>
            )}
          </span>
        ),
      },
      { accessorKey: "publisher", header: t("startup.publisher") },
      { accessorKey: "version", header: t("prog.version"), meta: { num: true } },
      {
        accessorKey: "install_date",
        header: t("prog.installed"),
        sortDescFirst: true,
        meta: { num: true },
        cell: ({ row }) =>
          row.original.install_date ? new Date(row.original.install_date).toLocaleDateString() : "",
      },
      {
        accessorKey: "size",
        header: t("prog.size"),
        sortDescFirst: true,
        meta: { num: true, csv: (r) => String(r.size) },
        cell: ({ row }) => (row.original.size ? fmtBytes(row.original.size) : ""),
      },
      {
        id: "scope",
        header: t("prog.scope"),
        accessorFn: (r) => t(SCOPE_KEYS[r.scope]),
      },
      {
        accessorKey: "location",
        header: t("startup.location"),
        meta: { path: true },
        cell: ({ row }) => <span title={row.original.location}>{row.original.location}</span>,
      },
      {
        accessorKey: "uninstall",
        header: t("prog.uninstaller"),
        meta: { path: true },
        cell: ({ row }) => <span title={row.original.uninstall}>{row.original.uninstall}</span>,
      },
      {
        accessorKey: "key",
        header: t("prog.key"),
        meta: { path: true },
        cell: ({ row }) => <span title={row.original.key}>{row.original.key}</span>,
      },
    ],
    [t],
  );

  const p = at?.p;
  return (
    <div className="split">
      <aside className="split-aside">
        <h2 className="sr-only">{t("sec.summary")}</h2>
        {items === null && !error ? (
          <CardsSkeleton n={3} />
        ) : (
          <div className="cards stacked">
            <MetricCard
              title={t("prog.card.installed")}
              value={items ? `${rows.length}` : "—"}
              detail={t("prog.card.installedDetail", { size: fmtBytes(totalSize) })}
            />
            <MetricCard
              title={t("prog.card.recent")}
              value={items ? `${recent.length}` : "—"}
              detail={recent.length ? recent.slice(0, 3).map((r) => r.name).join(", ") : t("prog.card.recentNone")}
            />
            <MetricCard
              title={t("prog.card.leftovers")}
              value={items ? `${leftovers.length}` : "—"}
              detail={leftovers.length ? leftovers.slice(0, 3).map((r) => r.name).join(", ") : t("prog.card.leftoversNone")}
            />
          </div>
        )}
      </aside>
      <div className="split-main">
        <div className="section-head end">
          <h2 className="sr-only">{t("tab.programs")}</h2>
          <label className="task-admin">
            <input
              type="checkbox"
              className="opt-switch"
              checked={showSystem}
              onChange={(e) => setShowSystem(e.target.checked)}
            />
            {t("prog.showSystem")}
          </label>
          <Button variant="outline" size="xs" onClick={() => void load()} disabled={busy}>
            <RefreshCwIcon className={busy ? "animate-spin" : undefined} />
            {t("files.refresh")}
          </Button>
        </div>
        {error ? (
          <div className="notice">{t("prog.error", { e: error })}</div>
        ) : items === null ? (
          <TableSkeleton cols={6} rows={14} />
        ) : (
          <DataTable
            exportName="programs"
            data={rows}
            columns={columns}
            initialSorting={[{ id: "name", desc: false }]}
            filter={{ placeholder: t("prog.filter"), fn: progFilter }}
            getRowId={(r) => r.id}
            columnsKey="programs"
            hiddenByDefault={HIDDEN}
            onRowMenu={openMenu}
          />
        )}
      </div>
      {p && (
        <div
          ref={ref}
          role="menu"
          className={PANEL}
          style={{ left: pos.left, top: pos.top }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          <Item destructive disabled={!p.uninstall} onClick={() => act("uninstall")}>
            {t("prog.uninstall")}
          </Item>
          {p.modify && <Item onClick={() => act("modify")}>{t("prog.modify")}</Item>}
          <Separator />
          <Item disabled={!p.location} onClick={() => act("reveal")}>
            {t("startup.reveal")}
          </Item>
          <Item onClick={() => act("registry")}>{t("reg.open")}</Item>
          <Item disabled={!fileOf(p)} onClick={() => act("details")}>
            {t("file.details")}
          </Item>
          <Item disabled={!fileOf(p)} onClick={() => act("vt")}>
            {t("file.virusTotal")}
          </Item>
          <Item onClick={() => act("web")}>{t("file.searchWeb")}</Item>
          <Item onClick={() => act("copy")}>{t("prog.copyName")}</Item>
        </div>
      )}
    </div>
  );
}
