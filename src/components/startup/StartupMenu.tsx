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
import { Item, PANEL, Separator, fitMenu } from "@/components/process/menuParts";
import { requestAdmin, useAdmin } from "@/lib/admin";
import { lookup } from "@/components/process/FileInfo";
import { openFileDetail } from "@/lib/detail";
import { useI18n } from "@/lib/i18n";
import { removeStartupItem, revealItemInDir, setStartupEnabled, writeText, openRegistry } from "@/lib/tauri";
import type { StartupItem } from "@/lib/types";

export const isMachine = (s: StartupItem) => s.source !== "run_user" && s.source !== "folder_user";
export const itemLabel = (s: StartupItem) => s.description || s.name.replace(/\.lnk$/i, "");
// tasks Windows ships itself (\Microsoft\…): hidden unless asked for
export const isWindowsTask = (s: StartupItem) => s.source === "task" && s.id.startsWith("task|\\Microsoft\\");

/**
 * Startup actions: enable / disable, open the file location, copy the command,
 * remove the entry. `run` is shared with the row's inline switch; `reload`
 * re-reads the list after a change.
 */
export function useStartupActions(reload: () => void) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const { elevated } = useAdmin();

  const fail = useCallback(
    (item: StartupItem, e: unknown) => {
      // machine-wide entries live in HKLM / ProgramData: point at admin mode
      if (isMachine(item) && elevated === false) {
        toast.error(t("startup.needAdmin", { name: itemLabel(item) }), {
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
        toast.error(`${t("startup.failed", { name: itemLabel(item) })}: ${e}`);
      }
    },
    [elevated, t],
  );

  return useCallback(
    async (item: StartupItem, action: "enable" | "disable" | "reveal" | "copy" | "remove" | "details" | "vt" | "web" | "registry") => {
      const name = itemLabel(item);
      try {
        switch (action) {
          case "enable":
          case "disable":
            await setStartupEnabled(item.id, action === "enable");
            toast.success(t(action === "enable" ? "startup.enabledToast" : "startup.disabledToast", { name }));
            break;
          case "reveal":
            await revealItemInDir(item.target);
            return;
          case "details":
            openFileDetail(item.target);
            return;
          case "registry":
            // location holds the Run key ("HKCU\…\Run")
            await openRegistry(item.location);
            return;
          case "vt":
          case "web":
            await lookup(action, item.target, item.company, t);
            return;
          case "copy":
            await writeText(item.command);
            toast.success(t("toast.copied"));
            return;
          case "remove": {
            const folder = item.source.startsWith("folder");
            const msg = t(
              item.source === "task"
                ? "startup.confirmRemoveTask"
                : folder
                  ? "startup.confirmRemoveFile"
                  : "startup.confirmRemove",
              { name },
            );
            if (!(await confirm(msg))) return;
            await removeStartupItem(item.id);
            toast.success(t("startup.removed", { name }));
            break;
          }
        }
        reload();
      } catch (e) {
        fail(item, e);
      }
    },
    [confirm, fail, reload, t],
  );
}

/** Right-click menu for startup rows; returns DataTable's `onRowMenu` opener and the element. */
export function useStartupMenu(run: ReturnType<typeof useStartupActions>) {
  const { t } = useI18n();
  const [at, setAt] = useState<{ x: number; y: number; item: StartupItem } | null>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  const ref = useRef<HTMLDivElement>(null);

  const open = useCallback((item: StartupItem, e: ReactMouseEvent) => {
    e.preventDefault();
    setAt({ x: e.clientX, y: e.clientY, item });
  }, []);
  const close = useCallback(() => setAt(null), []);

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

  const act = (action: Parameters<typeof run>[1]) => {
    const item = at?.item;
    close();
    if (item) void run(item, action);
  };

  const item = at?.item;
  const menu = item ? (
    <div
      ref={ref}
      role="menu"
      className={PANEL}
      style={{ left: pos.left, top: pos.top }}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {item.enabled ? (
        <Item onClick={() => act("disable")}>{t("startup.disable")}</Item>
      ) : (
        <Item onClick={() => act("enable")}>{t("startup.enable")}</Item>
      )}
      <Separator />
      <Item disabled={!item.exists || !item.target} onClick={() => act("details")}>
        {t("file.details")}
      </Item>
      <Item disabled={!item.exists} onClick={() => act("reveal")}>
        {t("startup.reveal")}
      </Item>
      <Item disabled={!item.exists || !item.target} onClick={() => act("vt")}>
        {t("file.virusTotal")}
      </Item>
      <Item disabled={!item.exists || !item.target} onClick={() => act("web")}>
        {t("file.searchWeb")}
      </Item>
      <Item disabled={!item.source.startsWith("run")} onClick={() => act("registry")}>
        {t("reg.open")}
      </Item>
      <Item onClick={() => act("copy")}>{t("startup.copyCommand")}</Item>
      <Separator />
      <Item destructive onClick={() => act("remove")}>
        {t("startup.remove")}
      </Item>
    </div>
  ) : null;

  return { open, menu };
}
