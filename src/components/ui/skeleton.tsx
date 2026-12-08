import type { CSSProperties } from "react";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

// Placeholder shapes shown while something loads, in the layout the data will
// take, so the page keeps its shape and stays usable instead of a "Loading…" line.

export function Skeleton({ className, style }: { className?: string; style?: CSSProperties }) {
  return <div className={cn("skel", className)} style={style} aria-hidden="true" />;
}

// fixed-looking variety without randomness (no jumping between renders)
const width = (r: number, c: number) => 45 + ((r * 7 + c * 13) % 5) * 11;

export function TableSkeleton({
  rows = 10,
  cols = 5,
  toolbar = true,
}: {
  rows?: number;
  cols?: number;
  toolbar?: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="skel-table" role="status">
      <span className="sr-only">{t("files.loading")}</span>
      {toolbar && <Skeleton className="skel-input" />}
      <div className="table-wrap">
        <table className="rx-table">
          <thead>
            <tr>
              {Array.from({ length: cols }, (_, c) => (
                <th key={c}>
                  <Skeleton className="skel-line" style={{ width: c === 0 ? "60%" : "40%" }} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: rows }, (_, r) => (
              <tr key={r}>
                {Array.from({ length: cols }, (_, c) => (
                  <td key={c}>
                    <Skeleton className="skel-line" style={{ width: `${width(r, c)}%` }} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function CardsSkeleton({ n = 3 }: { n?: number }) {
  return (
    <div className="cards stacked" aria-hidden="true">
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="card skel-card">
          <Skeleton className="skel-line" style={{ width: "50%" }} />
          <Skeleton className="skel-value" />
          <Skeleton className="skel-line" style={{ width: "70%" }} />
        </div>
      ))}
    </div>
  );
}

// a split section (cards aside + table) before its data arrives
export function SectionSkeleton({ cards = 3, cols = 6 }: { cards?: number; cols?: number }) {
  return (
    <div className="split">
      <aside className="split-aside">
        <CardsSkeleton n={cards} />
      </aside>
      <div className="split-main">
        <TableSkeleton cols={cols} rows={14} />
      </div>
    </div>
  );
}
