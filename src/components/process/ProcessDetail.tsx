import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { toast } from "sonner";
import { CopyIcon, FolderOpenIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { Sparkline } from "@/components/cards/Sparkline";
import { Segmented } from "@/components/layout/Segmented";
import { DataTable } from "@/components/tables/DataTable";
import { ProcIcon } from "@/components/tables/ProcIcon";
import { Button } from "@/components/ui/button";
import { useAdmin } from "@/lib/admin";
import { closeDetail, openDetail, useDetailPid } from "@/lib/detail";
import { fmtBytes } from "@/lib/format";
import { useI18n, type TFn } from "@/lib/i18n";
import { listModules, listOpenFiles, revealItemInDir, writeText } from "@/lib/tauri";
import type { Connection, ModuleInfo, ProcessSnapshot, Snapshot } from "@/lib/types";
import { TableSkeleton } from "@/components/ui/skeleton";
import { FileInfoView } from "./FileInfo";
import { HISTORY_LEN } from "@/hooks/useSnapshot";

type Tab = "file" | "modules" | "files" | "conns" | "children";

// Side panel with everything about one process: who it is, live graphs (from
// when the panel opened), and its modules, open files, connections and children.
export function ProcessDetail({ snapshot }: { snapshot: Snapshot }) {
  const pid = useDetailPid();
  if (pid === null) return null;
  // keyed by pid: a different process starts with fresh graphs and lists
  return <Panel key={pid} pid={pid} s={snapshot} />;
}

function fmtAge(secs: number, t: TFn) {
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (d > 0) return t("detail.age.dh", { d, h });
  if (h > 0) return t("detail.age.hm", { h, m });
  return t("detail.age.m", { m: Math.max(m, 0) });
}

function Panel({ pid, s }: { pid: number; s: Snapshot }) {
  const { t } = useI18n();
  const [tab, setTab] = useState<Tab>("file");

  // keep the last known data so a process that exits stays readable
  const last = useRef<ProcessSnapshot | null>(null);
  const live = s.processes.find((p) => p.pid === pid) ?? null;
  if (live) last.current = live;
  const p = last.current;

  // per-process history, one sample per snapshot while the panel is open
  const hist = useRef({ cpu: [] as number[], mem: [] as number[], io: [] as number[], at: null as Snapshot | null });
  if (live && hist.current.at !== s) {
    const h = hist.current;
    h.at = s;
    h.cpu.push(live.cpu);
    h.mem.push(live.memory);
    h.io.push(live.read_bps + live.write_bps);
    for (const a of [h.cpu, h.mem, h.io]) if (a.length > HISTORY_LEN) a.shift();
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeDetail();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const parent = p && p.parent ? s.processes.find((x) => x.pid === p.parent) : undefined;
  const children = useMemo(() => s.processes.filter((x) => x.parent === pid), [s.processes, pid]);
  const conns = useMemo(() => s.connections.filter((c) => c.pid === pid), [s.connections, pid]);

  const copy = async (text: string) => {
    await writeText(text);
    toast.success(t("toast.copied"));
  };

  const h = hist.current;
  const peak = (a: number[]) => Math.max(1, ...a) * 1.2;
  const now = Date.now() / 1000;

  return (
    <aside className="pd" aria-label={t("detail.title", { name: p?.name ?? String(pid) })}>
      <header className="pd-head">
        <ProcIcon exe={p?.exe ?? ""} />
        <div className="pd-title">
          <h2>{p?.description || p?.name || `PID ${pid}`}</h2>
          <p>
            {p?.name} · PID {pid}
            {p?.company ? ` · ${p.company}` : ""}
          </p>
        </div>
        <Button variant="ghost" size="icon-sm" onClick={closeDetail} aria-label={t("detail.close")}>
          <XIcon />
        </Button>
      </header>

      {!live && <div className="notice">{t("detail.gone")}</div>}
      {!p ? null : (
        <>
          <div className="pd-graphs">
            <figure>
              <figcaption>
                CPU <span className="pd-num">{live ? `${live.cpu.toFixed(1)}%` : "—"}</span>
              </figcaption>
              <Sparkline values={h.cpu} max={100} />
            </figure>
            <figure>
              <figcaption>
                {t("detail.memory")} <span className="pd-num">{fmtBytes(p.memory)}</span>
              </figcaption>
              <Sparkline values={h.mem} max={peak(h.mem)} />
            </figure>
            <figure>
              <figcaption>
                {t("detail.io")}{" "}
                <span className="pd-num">{live ? fmtBytes(live.read_bps + live.write_bps, "/s") : "—"}</span>
              </figcaption>
              <Sparkline values={h.io} max={peak(h.io)} />
            </figure>
          </div>

          <dl className="pd-info">
            <dt>{t("col.path")}</dt>
            <dd>
              <span className="pd-mono" title={p.exe}>
                {p.exe || "—"}
              </span>
              {p.exe && (
                <Button variant="ghost" size="icon-xs" onClick={() => void revealItemInDir(p.exe)} aria-label={t("menu.reveal")}>
                  <FolderOpenIcon />
                </Button>
              )}
            </dd>
            <dt>{t("detail.cmdline")}</dt>
            <dd>
              <span className="pd-mono pd-wrap">{p.cmdline || "—"}</span>
              {p.cmdline && (
                <Button variant="ghost" size="icon-xs" onClick={() => void copy(p.cmdline)} aria-label={t("detail.copyCmd")}>
                  <CopyIcon />
                </Button>
              )}
            </dd>
            <dt>{t("detail.parent")}</dt>
            <dd>
              {parent ? (
                <button type="button" className="pd-link" onClick={() => openDetail(parent.pid)}>
                  {parent.name} ({parent.pid})
                </button>
              ) : p.parent ? (
                t("detail.parentGone", { pid: p.parent })
              ) : (
                "—"
              )}
            </dd>
            <dt>{t("detail.user")}</dt>
            <dd>{p.user || "—"}</dd>
            <dt>{t("detail.started")}</dt>
            <dd>
              {p.start_time
                ? `${new Date(p.start_time * 1000).toLocaleString()} (${fmtAge(now - p.start_time, t)})`
                : "—"}
            </dd>
            <dt>{t("detail.threads")}</dt>
            <dd>
              {p.threads}
              {p.suspended ? ` · ${t("detail.suspended")}` : ""}
              {p.hung ? ` · ${t("detail.hung")}` : ""}
            </dd>
          </dl>

          <Segmented<Tab>
            label={t("detail.sections")}
            value={tab}
            onChange={setTab}
            options={[
              { id: "file", label: t("detail.tab.file") },
              { id: "modules", label: t("detail.tab.modules") },
              { id: "files", label: t("detail.tab.files") },
              { id: "conns", label: `${t("detail.tab.conns")} (${conns.length})` },
              { id: "children", label: `${t("detail.tab.children")} (${children.length})` },
            ]}
          />
          <div className="pd-tab">
            {tab === "file" && <FileInfoView path={p.exe} />}
            {tab === "modules" && <Modules pid={pid} />}
            {tab === "files" && <Files pid={pid} />}
            {tab === "conns" && <Conns rows={conns} exe={p.exe} />}
            {tab === "children" && <Children rows={children} />}
          </div>
        </>
      )}
    </aside>
  );
}

// on-demand lists share this: load once, refresh by hand
function useOnDemand<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = useCallback(async () => {
    setBusy(true);
    try {
      setData(await load());
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }, [load]);
  useEffect(() => void run(), [run]);
  return { data, error, busy, run };
}

function Toolbar({ busy, run, hint }: { busy: boolean; run: () => void; hint?: string }) {
  const { t } = useI18n();
  return (
    <div className="files-bar">
      <p className="files-hint">{hint}</p>
      <Button variant="outline" size="xs" onClick={run} disabled={busy}>
        <RefreshCwIcon className={busy ? "animate-spin" : undefined} />
        {t("files.refresh")}
      </Button>
    </div>
  );
}

function Modules({ pid }: { pid: number }) {
  const { t } = useI18n();
  const { elevated } = useAdmin();
  const load = useCallback(() => listModules(pid), [pid]);
  const { data, error, busy, run } = useOnDemand(load);
  const columns = useMemo<ColumnDef<ModuleInfo, any>[]>(
    () => [
      { accessorKey: "name", header: t("detail.module"), cell: ({ row }) => <span title={row.original.path}>{row.original.name}</span> },
      { accessorKey: "description", header: t("col.description"), meta: { path: true } },
      { accessorKey: "company", header: t("col.company"), meta: { path: true } },
      { accessorKey: "size", header: t("detail.size"), sortDescFirst: true, meta: { num: true }, cell: ({ row }) => fmtBytes(row.original.size) },
    ],
    [t],
  );
  if (error)
    return <div className="notice">{t(elevated ? "detail.modulesDenied" : "detail.modulesNeedAdmin", { e: error })}</div>;
  if (!data) return <TableSkeleton cols={4} rows={8} />;
  return (
    <>
      <Toolbar busy={busy} run={() => void run()} hint={t("detail.modulesCount", { n: data.length })} />
      <DataTable
        exportName="modules"
        data={data}
        columns={columns}
        initialSorting={[{ id: "name", desc: false }]}
        filter={{
          placeholder: t("detail.filterModules"),
          fn: (r, q) => r.path.toLowerCase().includes(q) || r.description.toLowerCase().includes(q) || r.company.toLowerCase().includes(q),
        }}
        getRowId={(r) => r.path}
      />
    </>
  );
}

function Files({ pid }: { pid: number }) {
  const { t } = useI18n();
  const load = useCallback(async () => (await listOpenFiles()).filter((f) => f.pid === pid), [pid]);
  const { data, error, busy, run } = useOnDemand(load);
  const columns = useMemo<ColumnDef<{ pid: number; path: string }, any>[]>(
    () => [
      {
        accessorKey: "path",
        header: t("col.file"),
        meta: { path: true },
        cell: ({ row }) => <span title={row.original.path}>{row.original.path}</span>,
      },
    ],
    [t],
  );
  if (error) return <div className="notice">{t("files.error", { e: error })}</div>;
  if (!data) return <TableSkeleton cols={1} rows={8} toolbar={false} />;
  return (
    <>
      <Toolbar busy={busy} run={() => void run()} hint={t("detail.filesHint")} />
      <DataTable data={data} columns={columns} initialSorting={[{ id: "path", desc: false }]} getRowId={(r) => r.path} />
    </>
  );
}

function Conns({ rows, exe }: { rows: Connection[]; exe: string }) {
  const { t } = useI18n();
  const columns = useMemo<ColumnDef<Connection, any>[]>(
    () => [
      { accessorKey: "protocol", header: "Proto" },
      { accessorKey: "local", header: "Local", meta: { path: true } },
      { accessorKey: "remote", header: t("col.remote"), meta: { path: true } },
      { accessorKey: "state", header: t("col.state") },
    ],
    [t],
  );
  if (!rows.length) return <div className="notice">{t("detail.noConns")}</div>;
  return (
    <DataTable
      data={rows}
      columns={columns}
      initialSorting={[{ id: "remote", desc: false }]}
      getRowId={(r) => `${r.protocol}:${r.local}:${r.remote}`}
      rowTarget={(r) => ({
        pid: r.pid,
        name: r.process,
        exe,
        conn: { protocol: r.protocol, local: r.local, remote: r.remote },
      })}
    />
  );
}

function Children({ rows }: { rows: ProcessSnapshot[] }) {
  const { t } = useI18n();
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
      { accessorKey: "pid", header: "PID", meta: { num: true } },
      { accessorKey: "cpu", header: t("col.cpuPct"), sortDescFirst: true, meta: { num: true }, cell: ({ row }) => row.original.cpu.toFixed(1) },
      { accessorKey: "memory", header: t("detail.memory"), sortDescFirst: true, meta: { num: true }, cell: ({ row }) => fmtBytes(row.original.memory) },
    ],
    [t],
  );
  if (!rows.length) return <div className="notice">{t("detail.noChildren")}</div>;
  return (
    <DataTable
      data={rows}
      columns={columns}
      initialSorting={[{ id: "name", desc: false }]}
      getRowId={(r) => String(r.pid)}
      rowTarget={(r) => ({ pid: r.pid, name: r.name, exe: r.exe })}
    />
  );
}
