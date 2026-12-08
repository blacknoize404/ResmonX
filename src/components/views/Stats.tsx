import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { toast } from "sonner";
import { Trash2Icon } from "lucide-react";
import { Segmented } from "@/components/layout/Segmented";
import { useConfirm } from "@/components/process/ConfirmProvider";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useI18n, type Lang, type MsgKey } from "@/lib/i18n";
import { ACCENT, fmtBytes } from "@/lib/format";
import { useSettings } from "@/lib/settings";
import { clearStats, getStats } from "@/lib/tauri";
import type { StatsAgg, StatsReport } from "@/lib/types";

type Range = "10m" | "1h" | "24h" | "7d";
const RANGE_S: Record<Range, number> = { "10m": 600, "1h": 3600, "24h": 86_400, "7d": 604_800 };
const RANGE_KEYS: Record<Range, MsgKey> = {
  "10m": "stats.range.10m",
  "1h": "stats.range.1h",
  "24h": "stats.range.24h",
  "7d": "stats.range.7d",
};

// order of the values in each sample (monitor/stats.rs)
const METRICS: { idx: number; label: MsgKey; pct: boolean }[] = [
  { idx: 0, label: "stats.cpu", pct: true },
  { idx: 1, label: "stats.mem", pct: true },
  { idx: 2, label: "stats.gpu", pct: true },
  { idx: 3, label: "stats.read", pct: false },
  { idx: 4, label: "stats.write", pct: false },
  { idx: 5, label: "stats.rx", pct: false },
  { idx: 6, label: "stats.tx", pct: false },
];

const fmtVal = (v: number, pct: boolean) => (pct ? `${v.toFixed(1)} %` : fmtBytes(v, "/s"));

function fmtSpan(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 1) return `${Math.round(ms / 1000)} s`;
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  return h % 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : `${Math.floor(h / 24)} d`;
}

function fmtTime(t: number, lang: Lang, withDay: boolean): string {
  const locale = lang === "es" ? "es-ES" : "en-US";
  const opts: Intl.DateTimeFormatOptions = withDay
    ? { weekday: "short", hour: "2-digit", minute: "2-digit" }
    : { hour: "2-digit", minute: "2-digit" };
  return new Date(t).toLocaleString(locale, opts);
}

// a break in the data (the app wasn't running, or a stalled tick) splits the line
function segments(points: StatsAgg[], step: number): StatsAgg[][] {
  const out: StatsAgg[][] = [];
  let cur: StatsAgg[] = [];
  for (const p of points) {
    if (cur.length && p.t - cur[cur.length - 1].t > step * 2.5) {
      out.push(cur);
      cur = [];
    }
    cur.push(p);
  }
  if (cur.length) out.push(cur);
  return out;
}

const W = 600;
const H = 110;

// Band from min to max per point, with the average as a line on top.
function RangeChart({
  report,
  idx,
  pct,
  withDay,
}: {
  report: StatsReport;
  idx: number;
  pct: boolean;
  withDay: boolean;
}) {
  const { lang } = useI18n();
  const [hover, setHover] = useState<StatsAgg | null>(null);
  const { from, to, step, points } = report;
  const span = Math.max(to - from, 1);
  const max = pct ? 100 : Math.max(1024, ...points.map((p) => p.hi[idx])) * 1.1;
  const x = (t: number) => ((t + step / 2 - from) / span) * W;
  const y = (v: number) => H - (Math.min(Math.max(v, 0), max) / max) * H;

  const segs = segments(points, step);
  const shapes = segs.map((seg, i) => {
    // a lone point gets a little width so it's visible
    const pts =
      seg.length > 1
        ? seg
        : [
            { ...seg[0], t: seg[0].t - step / 2 },
            { ...seg[0], t: seg[0].t + step / 2 },
          ];
    const hi = pts.map((p) => `${x(p.t).toFixed(1)},${y(p.hi[idx]).toFixed(1)}`);
    const lo = pts.map((p) => `${x(p.t).toFixed(1)},${y(p.lo[idx]).toFixed(1)}`).reverse();
    const avg = pts.map((p) => `${x(p.t).toFixed(1)},${y(p.avg[idx]).toFixed(1)}`);
    return (
      <g key={i}>
        <polygon points={[...hi, ...lo].join(" ")} fill={`${ACCENT}33`} />
        <polyline points={avg.join(" ")} fill="none" stroke={ACCENT} strokeWidth={1.5} />
      </g>
    );
  });

  const onMove = (e: MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const t = from + ((e.clientX - r.left) / r.width) * span - step / 2;
    let best: StatsAgg | null = null;
    for (const p of points) if (!best || Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
    setHover(best && Math.abs(best.t - t) <= step * 1.5 ? best : null);
  };

  const hx = hover ? (x(hover.t) / W) * 100 : 0;
  return (
    <div className="stat-chart" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        <line x1={0} x2={W} y1={H - 0.5} y2={H - 0.5} className="stat-axis" />
        {shapes}
        {hover && <line x1={x(hover.t)} x2={x(hover.t)} y1={0} y2={H} className="stat-cursor" />}
      </svg>
      {!pct && <span className="stat-max mono">{fmtBytes(max, "/s")}</span>}
      {hover && (
        <div className={`stat-tip${hx > 60 ? " left" : ""}`} style={{ left: `${hx}%` }}>
          <div className="stat-tip-time">{fmtTime(hover.t, lang, withDay)}</div>
          <div className="mono">
            {fmtVal(hover.lo[idx], pct)} · <b>{fmtVal(hover.avg[idx], pct)}</b> · {fmtVal(hover.hi[idx], pct)}
          </div>
        </div>
      )}
    </div>
  );
}

export function Stats() {
  const { t, lang } = useI18n();
  const confirm = useConfirm();
  const { pollMs } = useSettings();
  const [range, setRange] = useState<Range>("1h");
  const [report, setReport] = useState<StatsReport | null>(null);
  const inFlight = useRef(false);

  const load = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      setReport(await getStats(RANGE_S[range]));
    } catch (e) {
      console.error("stats error", e);
    } finally {
      inFlight.current = false;
    }
  }, [range]);

  useEffect(() => {
    setReport(null);
    void load();
    // the raw range moves every tick; minute buckets only need an occasional refresh
    const id = setInterval(() => void load(), range === "10m" ? pollMs : 10_000);
    return () => clearInterval(id);
  }, [load, range, pollMs]);

  const clear = async () => {
    if (!(await confirm(t("stats.confirmClear")))) return;
    try {
      await clearStats();
      await load();
    } catch (e) {
      toast.error(String(e));
    }
  };

  const covered = useMemo(() => {
    if (!report) return 0;
    return Math.min(report.points.length * report.step, report.to - report.from);
  }, [report]);

  const withDay = range === "7d";
  const sum = report?.summary;
  return (
    <div>
      <div className="section-head">
        <h2 className="sr-only">{t("tab.stats")}</h2>
        <p className="stat-coverage">
          {report &&
            (sum
              ? t("stats.coverage", { have: fmtSpan(covered), of: fmtSpan(RANGE_S[range] * 1000) })
              : t("stats.empty"))}
        </p>
        <div className="table-tools">
          <Segmented<Range>
            label={t("stats.range")}
            value={range}
            options={(Object.keys(RANGE_S) as Range[]).map((id) => ({ id, label: t(RANGE_KEYS[id]) }))}
            onChange={setRange}
          />
          <Button variant="outline" size="xs" onClick={() => void clear()} disabled={!sum}>
            <Trash2Icon />
            {t("stats.clear")}
          </Button>
        </div>
      </div>
      <div className="stat-grid">
        {METRICS.map((m) => (
          <figure key={m.idx} className="card stat-card">
            <figcaption>
              <span className="card-title">{t(m.label)}</span>
              {sum ? (
                <dl className="stat-nums">
                  <div>
                    <dt>{t("stats.min")}</dt>
                    <dd className="mono">{fmtVal(sum.lo[m.idx], m.pct)}</dd>
                  </div>
                  <div className="avg">
                    <dt>{t("stats.avg")}</dt>
                    <dd className="mono">{fmtVal(sum.avg[m.idx], m.pct)}</dd>
                  </div>
                  <div>
                    <dt>{t("stats.max")}</dt>
                    <dd className="mono">{fmtVal(sum.hi[m.idx], m.pct)}</dd>
                  </div>
                </dl>
              ) : report ? (
                <p className="stat-none">—</p>
              ) : (
                <Skeleton className="skel-line" style={{ width: "70%" }} />
              )}
            </figcaption>
            {report ? (
              <RangeChart report={report} idx={m.idx} pct={m.pct} withDay={withDay} />
            ) : (
              <Skeleton className="stat-chart" />
            )}
            {report && (
              <div className="stat-ticks mono">
                <span>{fmtTime(report.from, lang, withDay)}</span>
                <span>{t("stats.now")}</span>
              </div>
            )}
          </figure>
        ))}
      </div>
    </div>
  );
}
