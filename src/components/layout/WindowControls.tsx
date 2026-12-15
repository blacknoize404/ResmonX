import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Minus, Square, X } from "lucide-react";
import { useI18n } from "@/lib/i18n";

// Minimize / maximize-restore / close, drawn in place of the native caption
// buttons (the window is decorations:false). The restore glyph is two
// overlapping squares, like Windows'.
//
// Snap layouts: a native window (snap.rs) covers the maximize button so
// Windows 11 shows its flyout there. It takes the mouse, so its hover / pressed
// state comes back as the "maxbtn" event and the click is handled natively.
export function WindowControls() {
  const win = getCurrentWindow();
  const { t } = useI18n();
  const [maximized, setMaximized] = useState(false);
  const [nc, setNc] = useState<"none" | "hover" | "pressed">("none");
  const maxRef = useRef<HTMLButtonElement>(null);

  // keep the native window on the button: physical pixels from the client origin
  useEffect(() => {
    const el = maxRef.current;
    if (!el) return;
    const place = () => {
      const r = el.getBoundingClientRect();
      const k = window.devicePixelRatio;
      void invoke("set_max_button", {
        x: Math.round(r.left * k),
        y: Math.round(r.top * k),
        w: Math.round(r.width * k),
        h: Math.round(r.height * k),
      });
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    window.addEventListener("resize", place);
    const un = listen<"none" | "hover" | "pressed">("maxbtn", (e) => setNc(e.payload));
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", place);
      void un.then((f) => f());
    };
  }, []);

  useEffect(() => {
    void win.isMaximized().then(setMaximized);
    // resize fires on maximize/restore and on every edge drag; the icon only
    // needs the maximize bit, so re-reading it is cheap enough.
    const un = win.onResized(() => void win.isMaximized().then(setMaximized));
    return () => {
      void un.then((f) => f());
    };
  }, [win]);

  return (
    <div className="win-controls">
      <button
        className="win-btn"
        title={t("win.minimize")}
        aria-label={t("win.minimize")}
        onClick={() => void win.minimize()}
      >
        <Minus />
      </button>
      <button
        ref={maxRef}
        className="win-btn"
        data-nc={nc}
        title={t(maximized ? "win.restore" : "win.maximize")}
        aria-label={t(maximized ? "win.restore" : "win.maximize")}
        onClick={() => void win.toggleMaximize()}
      >
        {maximized ? <Copy /> : <Square />}
      </button>
      <button
        className="win-btn win-close"
        title={t("win.close")}
        aria-label={t("win.close")}
        onClick={() => void win.close()}
      >
        <X />
      </button>
    </div>
  );
}
