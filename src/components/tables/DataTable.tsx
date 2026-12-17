import { useMemo, useRef, useState, type CSSProperties, type ReactNode, useEffect } from "react";
import {
  flexRender,
  getCoreRowModel,
  getExpandedRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type ExpandedState,
  type Row,
  type RowData,
  type SortingState,
  type VisibilityState,
} from "@tanstack/react-table";
import { toast } from "sonner";
import { ChevronDown, ChevronRight, CopyIcon, DownloadIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useKillMany, useProcessMenu } from "@/components/process/ProcessMenu";
import { openDetail } from "@/lib/detail";
import { cn } from "@/lib/utils";
import { useI18n } from "@/lib/i18n";
import { takeFilterIntent, useFilterIntent } from "@/lib/launchIntent";
import { updateSettings, useSettings } from "@/lib/settings";
import { csvName, saveCsv, toCsv } from "@/lib/csv";
import { revealItemInDir, writeText } from "@/lib/tauri";
import { ColumnPicker } from "./ColumnPicker";
import { ColResizer, useColumnWidths, useMarquee } from "./colResize";
import type { CtxTarget } from "@/lib/types";

// Column meta: right-align, path ellipsis, and per-cell heatmap background.
declare module "@tanstack/react-table" {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<TData extends RowData, TValue> {
    num?: boolean;
    path?: boolean;
    cellStyle?: (row: TData) => CSSProperties | undefined;
    // CSV value when the raw accessor value isn't right (timestamps…)
    csv?: (row: TData) => string | number | null | undefined;
  }
}

interface DataTableProps<T> {
  data: T[];
  columns: ColumnDef<T, any>[];
  initialSorting?: SortingState;
  // optional filter input: fn receives the row and the lowercased query
  filter?: { placeholder: string; fn: (row: T, q: string) => boolean };
  // rows that map to a process target get the right-click actions menu
  rowTarget?: (row: T) => CtxTarget | null;
  // extra class for a row's <tr>, for state such as a suspended process
  rowClass?: (row: T) => string | undefined;
  // right-click menu for rows that aren't processes (services…)
  onRowMenu?: (row: T, e: React.MouseEvent) => void;
  getRowId?: (row: T, index: number) => string;
  // tree mode: rows nest under the row whose id parentId returns (needs getRowId).
  // Ignored while the filter has a query, so matches never hide inside a parent.
  // sum: numeric fields a parent shows as its branch total (own + descendants).
  // collapsed: branches start closed (Device Manager style) instead of open.
  tree?: { parentId: (row: T) => string | null; sum?: readonly (keyof T)[]; collapsed?: boolean };
  // While sorted by `column`, split the rows under one heading per label; `of`
  // gives a row's label index. A tree branch goes to the lowest index among its rows.
  groups?: { column: string; of: (row: T) => number; labels: string[] };
  // Adds a "Columns" picker; the choice is saved in settings under this key.
  // hiddenByDefault: column ids that start hidden.
  columnsKey?: string;
  // key a launch filter (--filter, --path) is addressed to; defaults to columnsKey
  filterKey?: string;
  hiddenByDefault?: string[];
  // Adds "Export CSV": the visible columns of the filtered, sorted rows.
  // The file is named ResmonX-<exportName>-<date>.csv.
  exportName?: string;
}

// Splits rows into roots + a children map. A row whose parent is missing is a
// root; rows only reachable through a cycle are promoted to roots too.
function buildTree<T>(rows: T[], id: (r: T) => string, parentId: (r: T) => string | null) {
  const ids = new Set(rows.map(id));
  const children = new Map<string, T[]>();
  const roots: T[] = [];
  for (const r of rows) {
    const p = parentId(r);
    if (p && p !== id(r) && ids.has(p)) {
      const list = children.get(p);
      if (list) list.push(r);
      else children.set(p, [r]);
    } else roots.push(r);
  }
  const seen = new Set<string>();
  const walk = (r: T) => {
    seen.add(id(r));
    for (const c of children.get(id(r)) ?? []) if (!seen.has(id(c))) walk(c);
  };
  roots.forEach(walk);
  for (const r of rows) {
    if (seen.has(id(r))) continue;
    // cycle: break it here
    for (const list of children.values()) {
      const i = list.indexOf(r);
      if (i >= 0) list.splice(i, 1);
    }
    roots.push(r);
    walk(r);
  }
  return { roots, children };
}

// Replaces every row that has children with a copy whose `keys` hold the branch
// total; counts maps those rows to how many processes the branch holds.
function sumTree<T>(
  roots: T[],
  children: Map<string, T[]>,
  id: (r: T) => string,
  keys: readonly (keyof T)[],
) {
  const outChildren = new Map<string, T[]>();
  const counts = new Map<string, number>();
  const agg = (r: T): T => {
    const kids = (children.get(id(r)) ?? []).map(agg);
    if (!kids.length) return r;
    const out = { ...r } as Record<keyof T, unknown>;
    for (const k of keys) {
      out[k] = kids.reduce((s, c) => s + (c[k] as number), r[k] as number);
    }
    outChildren.set(id(r), kids);
    counts.set(id(r), kids.reduce((n, c) => n + (counts.get(id(c)) ?? 1), 1));
    return out as T;
  };
  return { roots: roots.map(agg), children: outChildren, counts };
}

type GroupHead = { index: number; label: string; count: number };

// The row model lists expanded children right after their parent, so a group
// boundary only falls on depth-0 rows; each group keeps the sort order.
function arrange<T>(rows: Row<T>[], groups?: DataTableProps<T>["groups"]): (Row<T> | GroupHead)[] {
  if (!groups) return rows;
  const branch = (r: Row<T>): number => Math.min(groups.of(r.original), ...r.subRows.map(branch));
  const buckets = groups.labels.map(() => ({ roots: 0, rows: [] as Row<T>[] }));
  let cur = 0;
  for (const r of rows) {
    if (r.depth === 0) {
      cur = Math.max(0, Math.min(buckets.length - 1, branch(r)));
      buckets[cur].roots++;
    }
    buckets[cur].rows.push(r);
  }
  return buckets.flatMap((b, index) =>
    b.rows.length ? [{ index, label: groups.labels[index], count: b.roots }, ...b.rows] : [],
  );
}

// While held, rows keep the order they had when the hold began; a row that
// wasn't there yet (a new process, an expanded branch) goes right after the row
// it follows now. Not held, it just records the current order.
function holdOrder<T>(rows: Row<T>[], placed: Map<string, number>, hold: boolean): Row<T>[] {
  if (!hold || !placed.size) {
    placed.clear();
    rows.forEach((r, i) => placed.set(r.id, i));
    return rows;
  }
  let prev = -1;
  const keyed = rows.map((r, i) => {
    prev = placed.get(r.id) ?? prev + 1e-6;
    return { r, k: prev, i };
  });
  keyed.sort((a, b) => a.k - b.k || a.i - b.i);
  return keyed.map((x) => x.r);
}

export function DataTable<T>({
  data,
  columns,
  initialSorting,
  filter,
  rowTarget,
  rowClass,
  onRowMenu,
  getRowId,
  tree,
  groups,
  columnsKey,
  filterKey,
  hiddenByDefault,
  exportName,
}: DataTableProps<T>) {
  const [sorting, setSorting] = useState<SortingState>(initialSorting ?? []);
  // everything starts expanded; collapsing a branch is remembered by row id
  const [expanded, setExpanded] = useState<ExpandedState>(tree?.collapsed ? {} : true);
  const [query, setQuery] = useState("");
  // a filter from the command line, typed in once the table is here
  const intent = useFilterIntent(filterKey ?? columnsKey);
  useEffect(() => {
    if (intent === null) return;
    setQuery(intent);
    takeFilterIntent();
  }, [intent]);
  const openMenu = useProcessMenu();
  const killMany = useKillMany();
  const { t } = useI18n();
  const { widths, setWidth, resetAll } = useColumnWidths(columnsKey);
  const marquee = useMarquee();
  // rows keep their places while the pointer is over the table (values still update)
  const [hover, setHover] = useState(false);
  const placed = useRef<Map<string, number>>(new Map());
  // Selected processes, by PID (rows of one process select together). Click
  // selects one, Ctrl+click toggles, Shift+click takes the range from the last
  // click; Ctrl+A all shown, Esc none. Only tables whose rows are processes.
  const [picked, setPicked] = useState<Set<number>>(() => new Set());
  const lastPick = useRef<number | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  // a resized column clips its content to the chosen width (see colResize)
  const clip = (id: string, node: ReactNode) =>
    widths[id] ? (
      <div className="cell-clip" style={{ width: widths[id] }}>
        {node}
      </div>
    ) : (
      node
    );

  // "a|b" matches either term; a term of digits alone also matches a PID prefix
  const filtered = useMemo(() => {
    const terms = query
      .toLowerCase()
      .split("|")
      .map((q) => q.trim())
      .filter(Boolean);
    if (!filter || !terms.length) return data;
    const pidOf = (r: T) => (rowTarget ? String(rowTarget(r)?.pid ?? "") : "");
    return data.filter((r) => terms.some((q) => filter.fn(r, q) || (/^\d+$/.test(q) && pidOf(r).startsWith(q))));
  }, [data, query, filter, rowTarget]);

  const held = hover && sorting.length > 0;
  const treeOn = !!tree && !!getRowId && !query.trim();
  const shaped = useMemo(() => {
    if (!treeOn || !tree || !getRowId) return null;
    const id = (r: T) => getRowId(r, 0);
    const { roots, children } = buildTree(filtered, id, tree.parentId);
    if (!tree.sum?.length) return { roots, children, counts: null };
    return sumTree(roots, children, id, tree.sum);
  }, [treeOn, tree, getRowId, filtered]);

  // defaults, then whatever the user picked for this table
  const { columns: savedColumns } = useSettings();
  const visibility = useMemo<VisibilityState>(
    () => ({
      ...Object.fromEntries((hiddenByDefault ?? []).map((id) => [id, false])),
      ...(columnsKey ? savedColumns[columnsKey] : undefined),
    }),
    [hiddenByDefault, columnsKey, savedColumns],
  );
  const saveVisibility = (next: VisibilityState) => {
    if (columnsKey) updateSettings({ columns: { ...savedColumns, [columnsKey]: next } });
  };

  const table = useReactTable({
    data: shaped ? shaped.roots : filtered,
    columns,
    state: { sorting, expanded, columnVisibility: visibility },
    onColumnVisibilityChange: (u) => saveVisibility(typeof u === "function" ? u(visibility) : u),
    onSortingChange: setSorting,
    onExpandedChange: setExpanded,
    getSubRows: shaped && getRowId ? (r) => shaped.children.get(getRowId(r, 0)) : undefined,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
    getRowId,
  });

  // visible columns of the filtered rows, as the CSV export and Copy see them
  const tableData = () => {
    const cols = table.getVisibleLeafColumns().filter((c) => c.accessorFn || c.columnDef.meta?.csv);
    const head = cols.map((c) => (typeof c.columnDef.header === "string" ? c.columnDef.header : c.id));
    // own values, not a tree parent's branch totals; every row, collapsed or not
    const own = getRowId ? new Map(filtered.map((r, i) => [getRowId(r, i), r])) : null;
    const rows = table.getSortedRowModel().flatRows.map((row) => {
      const r = own?.get(row.id) ?? row.original;
      return cols.map((c) => {
        const v = c.columnDef.meta?.csv ? c.columnDef.meta.csv(r) : c.accessorFn!(r, row.index);
        return typeof v === "object" && v !== null ? JSON.stringify(v) : (v as string | number);
      });
    });
    return { head, rows };
  };

  // tab-separated text: pastes as a table into Excel, mail or chat
  const copyTable = async () => {
    const { head, rows } = tableData();
    const cell = (v: unknown) => (v == null ? "" : String(v).replace(/[\t\r\n]+/g, " "));
    try {
      await writeText([head, ...rows].map((r) => r.map(cell).join("\t")).join("\r\n"));
      toast.success(t("table.copied", { n: rows.length }));
    } catch (e) {
      toast.error(String(e));
    }
  };

  const exportCsv = async () => {
    const { head, rows } = tableData();
    try {
      const path = await saveCsv(csvName(exportName!), toCsv(head, rows));
      if (path) {
        toast.success(t("table.exported", { n: rows.length }), {
          action: { label: t("hw.showFile"), onClick: () => void revealItemInDir(path) },
        });
      }
    } catch (e) {
      toast.error(t("hw.exportFailed", { e: String(e) }));
    }
  };

  // rows as drawn, and the selection limited to what is shown
  const drawn = arrange(
    holdOrder(table.getRowModel().rows, placed.current, held),
    groups && sorting[0]?.id === groups.column ? groups : undefined,
  );
  const shownTargets = new Map<number, CtxTarget>();
  if (rowTarget)
    for (const item of drawn) {
      if (!("original" in item)) continue;
      const tg = rowTarget(item.original);
      if (tg && !shownTargets.has(tg.pid)) shownTargets.set(tg.pid, tg);
    }
  const selection = [...picked].filter((pid) => shownTargets.has(pid));
  const selectedTargets = selection.map((pid) => shownTargets.get(pid)!);

  const pick = (pid: number, e: { ctrlKey: boolean; shiftKey: boolean; metaKey: boolean }) => {
    const order = [...shownTargets.keys()];
    if (e.shiftKey && lastPick.current !== null && order.includes(lastPick.current)) {
      const [a, b] = [order.indexOf(lastPick.current), order.indexOf(pid)].sort((x, y) => x - y);
      const range = order.slice(a, b + 1);
      setPicked(new Set(e.ctrlKey ? [...selection, ...range] : range));
      return;
    }
    lastPick.current = pid;
    if (e.ctrlKey || e.metaKey) {
      const next = new Set(selection);
      if (next.has(pid)) next.delete(pid);
      else next.add(pid);
      setPicked(next);
    } else setPicked(new Set([pid]));
  };
  const onTableKey = (e: React.KeyboardEvent) => {
    if (!rowTarget) return;
    if (e.ctrlKey && e.key.toLowerCase() === "a") {
      e.preventDefault();
      setPicked(new Set(shownTargets.keys()));
    } else if (e.key === "Escape" && selection.length) {
      e.preventDefault();
      setPicked(new Set());
    } else if (e.key === "Enter" && selection.length === 1) {
      e.preventDefault();
      openDetail(selection[0]);
    } else if (e.key === "Delete" && selection.length) {
      e.preventDefault();
      killMany(selectedTargets);
    }
  };

  return (
    <>
      {(filter || columnsKey || exportName) && (
        <div className="table-toolbar">
          {filter && (
            <Input
              className="max-w-sm"
              placeholder={filter.placeholder}
              data-table-filter=""
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
          {(columnsKey || exportName) && (
            <div className="table-tools">
              {exportName && (
                <>
                  <Button variant="outline" size="sm" onClick={() => void copyTable()}>
                    <CopyIcon />
                    {t("table.copy")}
                  </Button>
                  <Button variant="outline" size="sm" onClick={exportCsv}>
                    <DownloadIcon />
                    {t("table.exportCsv")}
                  </Button>
                </>
              )}
              {columnsKey && (
                <ColumnPicker
                  table={table}
                  onReset={() => {
                    const { [columnsKey]: _, ...rest } = savedColumns;
                    updateSettings({ columns: rest });
                    resetAll();
                  }}
                />
              )}
            </div>
          )}
        </div>
      )}
      <div
        className="table-wrap"
        ref={wrapRef}
        tabIndex={rowTarget ? -1 : undefined}
        onKeyDown={rowTarget ? onTableKey : undefined}
      >
        <table className={cn("rx-table", rowTarget && "rows-pick")}>
          <thead>
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                {hg.headers.map((header) => {
                  const canSort = header.column.getCanSort();
                  const sorted = header.column.getIsSorted();
                  const id = header.column.id;
                  const head = header.column.columnDef.header;
                  const w = widths[id];
                  const inner = canSort ? (
                        // a real button so sorting works from the keyboard
                        <button
                          type="button"
                          className="sort-btn"
                          onClick={header.column.getToggleSortingHandler()}
                        >
                          {flexRender(header.column.columnDef.header, header.getContext())}
                          {sorted && (
                            <span
                              className={cn("sort-ind", held && "held")}
                              aria-hidden="true"
                              title={held ? t("table.sortHeld") : undefined}
                            >
                              {sorted === "asc" ? " ▲" : " ▼"}
                            </span>
                          )}
                        </button>
                      ) : (
                        flexRender(head, header.getContext())
                      );
                  return (
                    <th
                      key={header.id}
                      className={cn(canSort && "sortable")}
                      // a set width keeps the column there; the table's leftover
                      // space goes to the automatic columns instead (+28: padding)
                      style={w ? { width: w + 28 } : undefined}
                      aria-sort={
                        sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined
                      }
                    >
                      {w ? (
                        <div className="cell-clip" style={{ width: w }}>
                          {inner}
                        </div>
                      ) : (
                        inner
                      )}
                      {head !== "" && (
                        <ColResizer
                          label={typeof head === "string" ? head : id}
                          width={w}
                          onResize={(nw) => setWidth(id, nw)}
                        />
                      )}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody
            onMouseOver={marquee.onMouseOver}
            onMouseEnter={() => setHover(true)}
            onMouseLeave={() => {
              setHover(false);
              marquee.onMouseLeave();
            }}
          >
            {drawn.map((item) => {
              if (!("original" in item)) {
                return (
                  <tr key={`group-${item.index}`} className="group-row">
                    <th scope="colgroup" colSpan={table.getVisibleLeafColumns().length}>
                      {item.label}
                      <span className="group-count">{item.count}</span>
                    </th>
                  </tr>
                );
              }
              const row = item;
              const cells = row.getVisibleCells().map((cell, ci) => {
                const m = cell.column.columnDef.meta;
                const content = flexRender(cell.column.columnDef.cell, cell.getContext());
                return (
                  <td
                    key={cell.id}
                    className={cn(m?.num && "num", m?.path && !widths[cell.column.id] && "path")}
                    style={m?.cellStyle?.(row.original)}
                  >
                    {clip(cell.column.id, treeOn && ci === 0 ? (
                      // indent by depth, with an expander when the row has children
                      <span className="tree-cell" style={{ paddingLeft: row.depth * 16 }}>
                        {row.getCanExpand() ? (
                          <button
                            type="button"
                            className="tree-toggle"
                            aria-expanded={row.getIsExpanded()}
                            aria-label={t(row.getIsExpanded() ? "tree.collapse" : "tree.expand")}
                            onClick={row.getToggleExpandedHandler()}
                          >
                            {row.getIsExpanded() ? <ChevronDown /> : <ChevronRight />}
                          </button>
                        ) : (
                          <span className="tree-toggle" aria-hidden="true" />
                        )}
                        {content}
                        {shaped?.counts?.has(row.id) && (
                          <span
                            className="tree-count"
                            title={t("tree.count", { n: shaped.counts.get(row.id)! })}
                          >
                            {shaped.counts.get(row.id)}
                          </span>
                        )}
                      </span>
                    ) : (
                      content
                    ))}
                  </td>
                );
              });
              const target = rowTarget ? rowTarget(row.original) : null;
              return (
                <tr
                  key={row.id}
                  className={cn(
                    (target || onRowMenu) && "cursor-pointer",
                    target && picked.has(target.pid) && "row-selected",
                    rowClass?.(row.original),
                  )}
                  aria-selected={target ? picked.has(target.pid) : undefined}
                  onClick={
                    target
                      ? (e) => {
                          // controls inside the row (expand arrow, links) keep their own click
                          if ((e.target as HTMLElement).closest("button, a, input")) return;
                          pick(target.pid, e);
                          wrapRef.current?.focus({ preventScroll: true });
                        }
                      : undefined
                  }
                  onMouseDown={
                    target
                      ? (e) => {
                          // Shift/Ctrl+click and double-click pick rows, not text
                          if (e.shiftKey || e.ctrlKey || e.metaKey || e.detail > 1) {
                            e.preventDefault();
                            window.getSelection()?.removeAllRanges();
                          }
                        }
                      : undefined
                  }
                  onDoubleClick={target ? () => openDetail(target.pid) : undefined}
                  onContextMenu={
                    target
                      ? (e) => {
                          e.preventDefault();
                          // inside a multi-selection: the menu acts on all of it
                          if (picked.has(target.pid) && selection.length > 1) {
                            openMenu(e, target, selectedTargets);
                          } else {
                            lastPick.current = target.pid;
                            setPicked(new Set([target.pid]));
                            openMenu(e, target);
                          }
                        }
                      : onRowMenu
                        ? (e) => onRowMenu(row.original, e)
                        : undefined
                  }
                >
                  {cells}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
