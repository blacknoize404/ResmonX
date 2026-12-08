import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { toast } from "sonner";
import { Trash2Icon } from "lucide-react";
import { MetricCard } from "@/components/cards/MetricCard";
import { AdminNotice } from "@/components/layout/AdminButton";
import { Segmented } from "@/components/layout/Segmented";
import { useConfirm } from "@/components/process/ConfirmProvider";
import { DataTable } from "@/components/tables/DataTable";
import { ProcIcon } from "@/components/tables/ProcIcon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CardsSkeleton, TableSkeleton } from "@/components/ui/skeleton";
import { useI18n, type MsgKey, type TFn } from "@/lib/i18n";
import { useSettings } from "@/lib/settings";
import { clearHistory, getHistory } from "@/lib/tauri";
import type { HistoryEvent } from "@/lib/types";
import type { ViewProps } from "./props";

type Show = "all" | "procs" | "net" | "cpu" | "sys";

const CATEGORY: Record<string, Show> = {
  proc_start: "procs",
  proc_end: "procs",
  conn_open: "net",
  conn_close: "net",
  listen_open: "net",
  listen_close: "net",
  high_cpu: "cpu",
  sys: "sys",
};

const KIND_KEYS: Record<string, MsgKey> = {
  proc_start: "hist.kind.procStart",
  proc_end: "hist.kind.procEnd",
  conn_open: "hist.kind.connOpen",
  conn_close: "hist.kind.connClose",
  listen_open: "hist.kind.listenOpen",
  listen_close: "hist.kind.listenClose",
  high_cpu: "hist.kind.highCpu",
};

// the table only renders this many (no virtualization); the filter reaches all
const SHOW_MAX = 1500;
const KEEP_MAX = 10_000;
const HOUR = 3_600_000;

function kindLabel(e: HistoryEvent, t: TFn): string {
  if (e.kind === "sys")
    return t(
      e.level <= 1 ? "hist.kind.sysCritical" : e.level === 2 ? "hist.kind.sysError" : "hist.kind.sysWarning",
    );
  return KIND_KEYS[e.kind] ? t(KIND_KEYS[e.kind]) : e.kind;
}

// state color only: starts / opens ok, ends muted, CPU and warnings warn, errors crit
function kindClass(e: HistoryEvent): string {
  if (e.kind === "sys") return e.level <= 2 ? "badge-crit" : "badge-other";
  if (e.kind === "high_cpu") return "badge-other";
  return e.kind.endsWith("_start") || e.kind.endsWith("_open") ? "badge-run" : "badge-stop";
}

function fmtDuration(s: number): string {
  if (s < 1) return `${Math.round(s * 1000)} ms`;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
  const h = Math.floor(s / 3600);
  return h < 48 ? `${h} h ${Math.floor((s % 3600) / 60)} min` : `${Math.floor(h / 24)} d ${h % 24} h`;
}

function describe(e: HistoryEvent, t: TFn): string {
  switch (e.kind) {
    case "proc_start":
      return e.detail || e.path;
    case "proc_end": {
      const parts = [];
      if (e.num > 0) parts.push(t("hist.lived", { d: fmtDuration(e.num) }));
      if (e.extra) parts.push(t("hist.exitCode", { c: e.extra }));
      return parts.join(" · ");
    }
    case "conn_open":
    case "conn_close":
      return `${e.extra} → ${e.detail}`;
    case "listen_open":
    case "listen_close":
      return `${e.extra} ${e.detail}`;
    case "high_cpu":
      return t("hist.cpuPeak", { p: e.num.toFixed(1), s: e.extra });
    case "sys":
      return `${e.extra} · ID ${e.num} · ${e.detail}`;
    default:
      return e.detail;
  }
}

const fmtTime = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

// History section: what started, ended, connected and failed, newest first.
// Recorded by the monitor every tick (with or without this section open) and
// kept on disk, so it reaches back past restarts.
export function HistoryView({ snapshot: s }: ViewProps) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const { pollMs } = useSettings();
  const [events, setEvents] = useState<HistoryEvent[] | null>(null);
  const [show, setShow] = useState<Show>("all");
  const [query, setQuery] = useState("");
  const last = useRef(0);

  // first everything kept, then only what is newer than the last id seen
  const fetchNew = useCallback(async () => {
    try {
      const fresh = await getHistory(last.current);
      if (fresh.length) last.current = fresh[fresh.length - 1].id;
      setEvents((prev) => {
        const all = prev ? [...prev, ...fresh] : fresh;
        return all.length > KEEP_MAX ? all.slice(all.length - KEEP_MAX) : all;
      });
    } catch (e) {
      console.error("history", e);
      setEvents((prev) => prev ?? []);
    }
  }, []);
  useEffect(() => {
    void fetchNew();
    const id = setInterval(() => void fetchNew(), pollMs);
    return () => clearInterval(id);
  }, [fetchNew, pollMs]);

  const clear = async () => {
    if (!(await confirm(t("hist.confirmClear")))) return;
    try {
      await clearHistory();
      setEvents([]);
    } catch (e) {
      toast.error(String(e));
    }
  };

  const live = useMemo(() => new Map(s.processes.map((p) => [p.pid, p.name])), [s.processes]);

  const all = events ?? [];
  const hourAgo = Date.now() - HOUR;
  const recent = all.filter((e) => e.ts >= hourAgo);
  const count = (kind: string) => recent.filter((e) => e.kind === kind).length;
  const sysRecent = recent.filter((e) => e.kind === "sys");
  const sysErrors = sysRecent.filter((e) => e.level <= 2).length;

  const matching = useMemo(() => {
    const q = query.trim().toLowerCase();
    const out: HistoryEvent[] = [];
    // newest first, stop once the table has enough
    for (let i = all.length - 1; i >= 0 && out.length < SHOW_MAX; i--) {
      const e = all[i];
      if (show !== "all" && CATEGORY[e.kind] !== show) continue;
      if (
        q &&
        !(
          e.name.toLowerCase().includes(q) ||
          e.path.toLowerCase().includes(q) ||
          e.detail.toLowerCase().includes(q) ||
          e.extra.toLowerCase().includes(q) ||
          String(e.pid) === q
        )
      )
        continue;
      out.push(e);
    }
    return out;
  }, [all, show, query]);

  const columns = useMemo<ColumnDef<HistoryEvent, any>[]>(
    () => [
      {
        accessorKey: "ts",
        header: t("hist.time"),
        sortDescFirst: true,
        meta: { num: true, csv: (e) => new Date(e.ts).toLocaleString() },
        cell: ({ row }) => fmtTime(row.original.ts),
      },
      {
        id: "kind",
        accessorFn: (e) => kindLabel(e, t),
        header: t("hist.type"),
        cell: ({ row }) => (
          <span className={`badge ${kindClass(row.original)}`}>{kindLabel(row.original, t)}</span>
        ),
      },
      {
        accessorKey: "name",
        header: t("hist.source"),
        cell: ({ row }) => (
          <span className="pname" title={row.original.path}>
            {row.original.kind !== "sys" && <ProcIcon exe={row.original.path} />}
            <span className="pname-text">{row.original.name}</span>
          </span>
        ),
      },
      {
        accessorKey: "pid",
        header: "PID",
        sortDescFirst: true,
        meta: { num: true },
        cell: ({ row }) => row.original.pid || "",
      },
      {
        id: "detail",
        accessorFn: (e) => describe(e, t),
        header: t("hist.detail"),
        enableSorting: false,
        meta: { path: true },
        cell: ({ row }) => {
          const d = describe(row.original, t);
          return <span title={d}>{d}</span>;
        },
      },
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
    <div className="split">
      <aside className="split-aside">
        <h2 className="sr-only">{t("sec.summary")}</h2>
        {events === null ? (
          <CardsSkeleton n={4} />
        ) : (
          <div className="cards stacked">
            <MetricCard
              title={t("hist.card.started")}
              value={`${count("proc_start")}`}
              detail={t("hist.card.ended", { n: count("proc_end") })}
            />
            <MetricCard
              title={t("hist.card.conns")}
              value={`${count("conn_open")}`}
              detail={t("hist.card.connsDetail", { n: count("listen_open") })}
            />
            <MetricCard
              title={t("hist.card.cpu")}
              value={`${count("high_cpu")}`}
              detail={t("hist.card.cpuDetail")}
            />
            <MetricCard
              title={t("hist.card.sys")}
              value={`${sysRecent.length}`}
              detail={t("hist.card.sysDetail", { n: sysErrors })}
            />
          </div>
        )}
      </aside>
      <div className="split-main">
        <div className="section-head end">
          <h2 className="sr-only">{t("tab.history")}</h2>
          <Input
            className="max-w-sm"
            placeholder={t("filter.history")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <Segmented<Show>
            label={t("hist.show")}
            value={show}
            onChange={setShow}
            options={[
              { id: "all", label: t("svc.show.all") },
              { id: "procs", label: t("hist.show.procs") },
              { id: "net", label: t("hist.show.net") },
              { id: "cpu", label: t("hist.show.cpu") },
              { id: "sys", label: t("hist.show.sys") },
            ]}
          />
          <Button variant="outline" size="xs" onClick={() => void clear()} disabled={!all.length}>
            <Trash2Icon />
            {t("hist.clear")}
          </Button>
        </div>
        {!s.etw && <AdminNotice text={t("hist.needAdmin")} />}
        {events === null ? (
          <TableSkeleton cols={6} rows={14} toolbar={false} />
        ) : (
          <>
            {matching.length >= SHOW_MAX && <p className="files-hint">{t("hist.capped", { n: SHOW_MAX })}</p>}
            <DataTable
              exportName="history"
              data={matching}
              columns={columns}
              initialSorting={[{ id: "ts", desc: true }]}
              getRowId={(e) => String(e.id)}
              columnsKey="history"
              hiddenByDefault={["path"]}
              rowTarget={(e) =>
                e.kind !== "sys" && e.pid && live.get(e.pid) === e.name
                  ? { pid: e.pid, name: e.name, exe: e.path }
                  : null
              }
            />
          </>
        )}
      </div>
    </div>
  );
}
