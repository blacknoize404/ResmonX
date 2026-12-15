import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { toast } from "sonner";
import { useConfirm } from "@/components/process/ConfirmProvider";
import { Item, PANEL, Separator, fitFlyout, fitMenu } from "@/components/process/menuParts";
import { requestAdmin, useAdmin } from "@/lib/admin";
import { lookup } from "@/components/process/FileInfo";
import { openDetail, openFileDetail } from "@/lib/detail";
import { useI18n, type MsgKey } from "@/lib/i18n";
import { revealItemInDir, serviceControl, writeText, openRegistry } from "@/lib/tauri";
import type { ServiceSnapshot } from "@/lib/types";
import { cn } from "@/lib/utils";

export const START_TYPES: { id: string; key: MsgKey }[] = [
  { id: "auto", key: "svc.start.auto" },
  { id: "delayed", key: "svc.start.delayed" },
  { id: "manual", key: "svc.start.manual" },
  { id: "disabled", key: "svc.start.disabled" },
];

// what the menu needs from a row: services and driver services alike
// pid: the process hosting a service (drivers have none)
export type MenuService = Pick<ServiceSnapshot, "name" | "display" | "state" | "start_type" | "path"> & {
  pid?: number;
};

/**
 * Right-click menu for service rows: start / stop / restart by state, the
 * start type as a submenu, copy the name. Returns the opener for DataTable's
 * `onRowMenu` and the menu element to render once per view.
 * driver: for driver services — no delayed start or restart, a boot / system
 * start type stays locked (changing it can leave Windows unable to boot),
 * stronger confirmations, and Open file location. onDone runs after an action.
 */
export function useServiceMenu(opts: { driver?: boolean; onDone?: () => void } = {}) {
  const { driver, onDone } = opts;
  const { t } = useI18n();
  const confirm = useConfirm();
  const { elevated } = useAdmin();
  const [at, setAt] = useState<{ x: number; y: number; svc: MenuService } | null>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [subPos, setSubPos] = useState({ left: 0, top: 0 });
  const ref = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);

  const open = useCallback((svc: MenuService, e: ReactMouseEvent) => {
    e.preventDefault();
    setAt({ x: e.clientX, y: e.clientY, svc });
    setAnchor(null);
  }, []);
  const close = useCallback(() => {
    setAt(null);
    setAnchor(null);
  }, []);

  useEffect(() => {
    if (!at) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("click", close);
    document.addEventListener("keydown", onKey);
    document.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("scroll", close, true);
    };
  }, [at, close]);

  useLayoutEffect(() => {
    if (at && ref.current) setPos(fitMenu(at.x, at.y, ref.current));
  }, [at]);
  useLayoutEffect(() => {
    if (anchor && subRef.current) setSubPos(fitFlyout(anchor, subRef.current));
  }, [anchor]);

  const run = async (svc: MenuService, action: string) => {
    const name = svc.display || svc.name;
    if (action === "copy") {
      await writeText(svc.name);
      toast.success(t("toast.copied"));
      return;
    }
    if (action === "reveal") {
      await revealItemInDir(svc.path).catch((e) => toast.error(String(e)));
      return;
    }
    if (action === "details") {
      openFileDetail(svc.path);
      return;
    }
    if (action === "process" && svc.pid) {
      openDetail(svc.pid);
      return;
    }
    if (action === "registry") {
      // services and drivers share this key
      await openRegistry(`HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Services\\${svc.name}`).catch((e) =>
        toast.error(String(e)),
      );
      return;
    }
    if (action === "vt" || action === "web") {
      await lookup(action, svc.path, "", t);
      return;
    }
    if (driver && action === "stop" && !(await confirm(t("drv.confirmStop", { name })))) return;
    if (driver && action === "disabled" && !(await confirm(t("drv.confirmDisable", { name })))) return;
    if (!driver && action === "stop" && !(await confirm(t("svc.confirmStop", { name })))) return;
    if (action === "restart" && !(await confirm(t("svc.confirmRestart", { name })))) return;
    if (!driver && action === "disabled" && !(await confirm(t("svc.confirmDisable", { name })))) return;
    try {
      await serviceControl(svc.name, action);
      const done: Record<string, MsgKey> = {
        start: "svc.started",
        stop: "svc.stoppedToast",
        restart: "svc.restarting",
      };
      toast.success(t(done[action] ?? "svc.startTypeSet", { name }));
      onDone?.();
    } catch (e) {
      // without the helper Windows refuses: point at admin mode
      if (elevated === false) {
        toast.error(t("svc.needAdmin", { name }), {
          action: {
            label: t("admin.button"),
            onClick: () =>
              void requestAdmin({
                ok: t("admin.ok"),
                cancelled: t("admin.cancelled"),
                failed: t("admin.failed"),
              }),
          },
        });
      } else {
        toast.error(`${t("svc.failed", { name })}: ${e}`);
      }
    }
  };

  const act = (action: string) => {
    const svc = at?.svc;
    close();
    if (svc) void run(svc, action);
  };

  const svc = at?.svc;
  const running = svc?.state === "running";
  const stopped = svc?.state === "stopped";
  // boot / system drivers: Windows needs them to start, keep their start type
  const locked = !!driver && (svc?.start_type === "boot" || svc?.start_type === "system");
  const types = driver ? START_TYPES.filter((s) => s.id !== "delayed") : START_TYPES;
  const menu = svc ? (
    <>
      <div
        ref={ref}
        role="menu"
        className={PANEL}
        style={{ left: pos.left, top: pos.top }}
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.preventDefault()}
        onMouseOver={(e) => {
          if (!(e.target as HTMLElement).closest("[data-sub]")) setAnchor(null);
        }}
      >
        {stopped && (
          <Item disabled={svc.start_type === "disabled"} onClick={() => act("start")}>
            {t("svc.start")}
          </Item>
        )}
        {running && (
          <>
            <Item destructive onClick={() => act("stop")}>
              {t("svc.stop")}
            </Item>
            {!driver && <Item onClick={() => act("restart")}>{t("svc.restart")}</Item>}
          </>
        )}
        {(stopped || running) && <Separator />}
        <Item
          sub
          disabled={locked}
          title={locked ? t("drv.lockedType") : undefined}
          active={!!anchor}
          onMouseEnter={(e) => setAnchor(e.currentTarget.getBoundingClientRect())}
          onClick={(e) => setAnchor(e.currentTarget.getBoundingClientRect())}
        >
          {t("svc.startType")}
        </Item>
        <Separator />
        {driver && svc.path && (
          <>
            <Item onClick={() => act("details")}>{t("file.details")}</Item>
            <Item onClick={() => act("reveal")}>{t("drv.reveal")}</Item>
            <Item onClick={() => act("vt")}>{t("file.virusTotal")}</Item>
            <Item onClick={() => act("web")}>{t("file.searchWeb")}</Item>
          </>
        )}
        <Item onClick={() => act("registry")}>{t("reg.open")}</Item>
        {!!svc.pid && <Item onClick={() => act("process")}>{t("svc.goToProcess")}</Item>}
        <Item onClick={() => act("copy")}>{t("svc.copyName")}</Item>
      </div>
      {anchor && !locked && (
        <div
          ref={subRef}
          role="menu"
          aria-label={t("svc.startType")}
          className={cn(PANEL, "min-w-56")}
          style={{ left: subPos.left, top: subPos.top }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          {types.map((s) => (
            <Item key={s.id} onClick={() => act(s.id)}>
              <span className="mr-2 inline-block w-3" aria-hidden="true">
                {svc.start_type === s.id ? "✓" : ""}
              </span>
              {svc.start_type === s.id && <span className="sr-only">{t("prio.current")}</span>}
              {t(s.key)}
            </Item>
          ))}
        </div>
      )}
    </>
  ) : null;

  return { open, menu };
}
