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
// (a marquee), back and forth, then stops when it leaves: a process name
// (.pname-text), a resized column's .cell-clip or a path cell. It moves the
// element's scrollLeft, which reaches exactly the end of the text and never
// changes layout (animating text-indent resized table columns mid-scroll).
// Off with reduced motion.
const SPEED = 50; // px per second
const PAUSE = 1000; // ms held at each end
// eases in and out of each slide
const ease = (p: number) => (1 - Math.cos(Math.PI * p)) / 2;

export function useMarquee() {
  const active = useRef<{ el: HTMLElement; raf: number } | null>(null);

  const stop = () => {
    const a = active.current;
    if (!a) return;
    cancelAnimationFrame(a.raf);
    a.el.scrollLeft = 0;
    a.el.classList.remove("marquee");
    active.current = null;
  };

  const onMouseOver = (e: MouseEvent<HTMLElement>) => {
    const td = (e.target as HTMLElement).closest("td");
    // the name next to an icon moves on its own (the icon stays put); other
    // cells move as a whole: a resized column's clip, or a path cell
    const el =
      td &&
      ((td.querySelector(".pname-text") as HTMLElement | null) ??
        (td.querySelector(".cell-clip") as HTMLElement | null) ??
        (td.classList.contains("path") ? td : null));
    if (el === active.current?.el) return;
    stop();
    if (!el || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // ellipsis off first: it changes what overflows
    el.classList.add("marquee");
    const max = el.scrollWidth - el.clientWidth;
    if (max <= 1) {
      el.classList.remove("marquee");
      return;
    }
    const travel = (max / SPEED) * 1000;
    const cycle = 2 * (PAUSE + travel);
    const t0 = performance.now();
    const step = (now: number) => {
      // slide to the end, hold, slide back to the start, hold, repeat
      const t = (now - t0) % cycle;
      const x =
        t < travel
          ? ease(t / travel)
          : t < travel + PAUSE
            ? 1
            : t < 2 * travel + PAUSE
              ? 1 - ease((t - travel - PAUSE) / travel)
              : 0;
      el.scrollLeft = x * max;
      if (active.current) active.current.raf = requestAnimationFrame(step);
    };
    active.current = { el, raf: requestAnimationFrame(step) };
  };

  return { onMouseOver, onMouseLeave: stop };
}
