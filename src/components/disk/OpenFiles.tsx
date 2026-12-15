import { useCallback, useEffect, useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { toast } from "sonner";
import { RefreshCwIcon } from "lucide-react";
import { DataTable } from "@/components/tables/DataTable";
import { ProcIcon } from "@/components/tables/ProcIcon";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/process/ConfirmProvider";
import { useI18n } from "@/lib/i18n";
import { closeFileHandle, killProcess, listOpenFiles } from "@/lib/tauri";
import { TableSkeleton } from "@/components/ui/skeleton";
import type { OpenFile, Snapshot } from "@/lib/types";

const REFRESH_MS = 5000;

interface Row extends OpenFile {
  name: string;
  exe: string;
}

// Files currently held open by each process, and the two ways to release one:
// close just that handle inside the process, or close the process.
export function OpenFiles({ s }: { s: Snapshot }) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [files, setFiles] = useState<OpenFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      setFiles(await listOpenFiles());
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  // scanning every handle is heavy: only while this tab is open, every few seconds
  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(id);
  }, [load]);

  const procs = useMemo(() => new Map(s.processes.map((p) => [p.pid, p])), [s.processes]);
  const rows = useMemo<Row[]>(
    () =>
      (files ?? []).map((f) => ({
        ...f,
        name: procs.get(f.pid)?.name ?? "?",
        exe: procs.get(f.pid)?.exe ?? "",
      })),
    [files, procs],
  );

  const closeHandle = useCallback(
    async (r: Row) => {
      if (!(await confirm(t("files.confirmClose", { file: r.path, name: r.name })))) return;
      try {
        await closeFileHandle(r.pid, r.path);
        toast.success(t("files.closed", { name: r.name }));
        void load();
      } catch (e) {
        toast.error(`Error: ${e}`);
      }
    },
    [confirm, load, t],
  );

  const closeApp = useCallback(
    async (r: Row) => {
      if (!(await confirm(t("files.confirmKill", { name: r.name, pid: r.pid })))) return;
      try {
        await killProcess(r.pid);
        toast.success(t("files.killed", { name: r.name }));
        void load();
      } catch (e) {
        toast.error(`Error: ${e}`);
      }
    },
    [confirm, load, t],
  );

  const columns = useMemo<ColumnDef<Row, any>[]>(
    () => [
      {
        accessorKey: "path",
        header: t("col.file"),
        meta: { path: true },
        cell: ({ row }) => <span title={row.original.path}>{row.original.path}</span>,
      },
      {
        accessorKey: "name",
        header: t("files.usedBy"),
        cell: ({ row }) => (
          <span className="pname">
            <ProcIcon exe={row.original.exe} />
            <span className="pname-text">{row.original.name}</span>
          </span>
        ),
      },
      { accessorKey: "pid", header: "PID", sortDescFirst: true, meta: { num: true } },
      {
        id: "actions",
        header: "",
        enableSorting: false,
        cell: ({ row }) => (
          <span className="row-actions">
            <Button variant="outline" size="xs" onClick={() => void closeHandle(row.original)}>
              {t("files.closeHandle")}
            </Button>
            <Button variant="outline" size="xs" onClick={() => void closeApp(row.original)}>
              {t("files.closeApp")}
            </Button>
          </span>
        ),
      },
    ],
    [closeApp, closeHandle, t],
  );

  return (
    <>
      <div className="files-bar">
        <p className="files-hint">{s.etw ? t("files.hint") : t("files.hintNoAdmin")}</p>
        <Button variant="outline" size="xs" onClick={() => void load()} disabled={busy}>
          <RefreshCwIcon className={busy ? "animate-spin" : undefined} />
          {t("files.refresh")}
        </Button>
      </div>
      {error ? (
        <div className="notice">{t("files.error", { e: error })}</div>
      ) : files === null ? (
        <TableSkeleton cols={4} />
      ) : (
        <DataTable
          exportName="open-files"
          filterKey="openfiles"
          data={rows}
          columns={columns}
          initialSorting={[{ id: "path", desc: false }]}
          filter={{
            placeholder: t("files.filter"),
            fn: (r, q) =>
              r.path.toLowerCase().includes(q) ||
              r.name.toLowerCase().includes(q) ||
              String(r.pid) === q,
          }}
          rowTarget={(r) => ({ pid: r.pid, name: r.name, exe: r.exe })}
          getRowId={(r) => `${r.pid}:${r.path}`}
        />
      )}
    </>
  );
}
