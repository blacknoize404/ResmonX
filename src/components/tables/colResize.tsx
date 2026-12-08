import { useCallback, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { useI18n } from "@/lib/i18n";
import { updateSettings, useSettings } from "@/lib/settings";

// Column widths for DataTable. Only columns the user resized get a width (the
// rest keep the auto layout); with a columnsKey they persist in settings.
export function useColumnWidths(columnsKey?: string) {
  const { colWidths } = useSettings();
  const [local, setLocal] = useState<Record<string, number>>({});
  const widths = columnsKey ? (colWidths[columnsKey] ?? {}) : local;

  const setWidth = useCallback(
    (id: string, w: number | null) => {
      const next = { ...widths };
      if (w === null) delete next[id];
      else next[id] = Math.round(w);
      if (columnsKey) updateSettings({ colWidths: { ...colWidths, [columnsKey]: next } });
      else setLocal(next);
    },
    [widths, columnsKey, colWidths],
  );

  const resetAll = useCallback(() => {
    if (columnsKey) {
      const { [columnsKey]: _, ...rest } = colWidths;
      updateSettings({ colWidths: rest });
    } else setLocal({});
  }, [columnsKey, colWidths]);

  return { widths, setWidth, resetAll };
}

const MIN = 48;

/**
 * Drag handle on a header's right edge. Dragging sets the column's width from
 * its rendered one; double-click goes back to automatic. Focusable separator:
 * arrow keys resize by 16 px, Delete resets.
 */
export function ColResizer({
  label,
  width,
  onResize,
}: {
  label: string;
  width: number | undefined;
  onResize: (w: number | null) => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLSpanElement>(null);
  // inner width of the header: its rendered width minus the 14 px side padding
  const current = () => width ?? (ref.current?.parentElement?.clientWidth ?? 148) - 28;

  const onPointerDown = (e: PointerEvent<HTMLSpanElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const start = e.clientX;
    const base = current();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const move = (ev: globalThis.PointerEvent) => onResize(Math.max(MIN, base + ev.clientX - start));
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      document.body.classList.remove("col-resizing");
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    document.body.classList.add("col-resizing");
  };

  const onKeyDown = (e: KeyboardEvent<HTMLSpanElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      onResize(Math.max(MIN, current() + (e.key === "ArrowRight" ? 16 : -16)));
    } else if (e.key === "Delete" || e.key === "Backspace") {
      onResize(null);
    }
  };

  return (
    <span
      ref={ref}
      role="separator"
      aria-orientation="vertical"
      aria-label={t("table.resize", { col: label })}
      aria-valuenow={width}
      tabIndex={0}
      className="col-resizer"
      onPointerDown={onPointerDown}
      onDoubleClick={() => onResize(null)}
      onClick={(e: MouseEvent) => e.stopPropagation()}
      onKeyDown={onKeyDown}
    />
  );
}

// Text clipped by its column scrolls while the pointer is over the cell
// (a marquee), back and forth, then stops when it leaves. Clipping elements
// are a resized column's .cell-clip and path cells. Off with reduced motion.
export function useMarquee() {
  const active = useRef<HTMLElement | null>(null);

  const stop = () => {
    active.current?.classList.remove("marquee");
    active.current = null;
  };

  const onMouseOver = (e: MouseEvent<HTMLElement>) => {
    const td = (e.target as HTMLElement).closest("td");
    const el =
      td &&
      ((td.querySelector(".cell-clip") as HTMLElement | null) ?? (td.classList.contains("path") ? td : null));
    if (el === active.current) return;
    stop();
    if (!el || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const over = el.scrollWidth - el.clientWidth;
    if (over <= 1) return;
    el.style.setProperty("--mq", `-${over + 8}px`);
    // about 60 px/s, never too quick for a short overflow
    el.style.setProperty("--mq-dur", `${Math.max(2, over / 60 + 1.5)}s`);
    el.classList.add("marquee");
    active.current = el;
  };

  return { onMouseOver, onMouseLeave: stop };
}
