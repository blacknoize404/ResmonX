import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { lookupProcess } from "@/hooks/useSnapshot";
import { useConfirm } from "./ConfirmProvider";
import {
  blockProcessNet,
  blockRemoteIp,
  closeConnection,
  getPriority,
  killProcess,
  killProcessTree,
  resumeProcess,
  revealItemInDir,
  setPriority,
  suspendProcess,
  switchToWindow,
  writeText,
  type Priority,
} from "@/lib/tauri";
import type { MsgKey } from "@/lib/i18n";
import { useI18n } from "@/lib/i18n";
import type { CtxTarget } from "@/lib/types";
import { cn } from "@/lib/utils";

// One shared process menu for the whole app, opened on right-click. This avoids
// wrapping every table row in its own Radix ContextMenu (hundreds of instances
// re-rendering each poll tick — the migration's main CPU/RAM regression).
type OpenFn = (e: ReactMouseEvent | MouseEvent, target: CtxTarget) => void;

const Ctx = createContext<OpenFn>(() => {});
export function useProcessMenu() {
  return useContext(Ctx);
}

interface MenuState {
  open: boolean;
  x: number;
  y: number;
  target: CtxTarget | null;
}

const CLOSED: MenuState = { open: false, x: 0, y: 0, target: null };

// highest first, as Task Manager lists them
const PRIORITIES: { id: Priority; key: MsgKey }[] = [
  { id: "realtime", key: "prio.realtime" },
  { id: "high", key: "prio.high" },
  { id: "above", key: "prio.above" },
  { id: "normal", key: "prio.normal" },
  { id: "below", key: "prio.below" },
  { id: "idle", key: "prio.idle" },
];

// "1.2.3.4:443" -> "1.2.3.4". An IPv6 host keeps colons after the split, which
// is how we know SetTcpEntry can't touch that row.
function hostOf(addr: string): { host: string; v6: boolean } {
  const i = addr.lastIndexOf(":");
  const host = i === -1 ? addr : addr.slice(0, i);
  return { host, v6: host.includes(":") };
}

// A remote host we can write a firewall rule against (listeners and UDP rows
// report a wildcard instead).
function isRealHost(host: string): boolean {
  return host.length > 0 && host !== "*" && host !== "0.0.0.0" && host !== "::";
}

function Item({
  onClick,
  onMouseEnter,
  destructive,
  disabled,
  active,
  sub,
  title,
  children,
}: {
  onClick?: (e: ReactMouseEvent<HTMLDivElement>) => void;
  onMouseEnter?: (e: ReactMouseEvent<HTMLDivElement>) => void;
  destructive?: boolean;
  disabled?: boolean;
  active?: boolean; // its submenu is open
  sub?: boolean; // opens a submenu
  title?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "relative flex cursor-pointer items-center rounded-sm px-2 py-1.5 text-sm select-none",
        !disabled && "hover:bg-accent hover:text-accent-foreground",
        active && "bg-accent text-accent-foreground",
        destructive && "text-destructive hover:bg-destructive/10 hover:text-destructive",
        disabled && "cursor-default opacity-50",
      )}
      title={title}
      data-sub={sub ? "" : undefined}
      aria-haspopup={sub ? "menu" : undefined}
      aria-expanded={sub ? !!active : undefined}
      onClick={disabled ? undefined : onClick}
      onMouseEnter={onMouseEnter}
    >
      {children}
      {sub && <ChevronRight className="ml-auto size-4 opacity-60" aria-hidden="true" />}
    </div>
  );
}

const Separator = () => <div className="-mx-1 my-1 h-px bg-border" />;

const PANEL =
  "fixed z-[1000] max-h-[calc(100vh-8px)] min-w-52 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md";

export function ProcessMenuProvider({ children }: { children: ReactNode }) {
  const confirm = useConfirm();
  const { t } = useI18n();
  const [menu, setMenu] = useState<MenuState>(CLOSED);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  // Priority flyout, anchored to its item. Rendered beside the menu rather than
  // inside it: the menu scrolls, which would clip a child popup.
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [subPos, setSubPos] = useState({ left: 0, top: 0 });
  const [prio, setPrio] = useState<Priority | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);

  const open = useCallback<OpenFn>((e, target) => {
    setMenu({ open: true, x: e.clientX, y: e.clientY, target });
    setAnchor(null);
    setPrio(null);
  }, []);
  const close = useCallback(() => {
    setMenu(CLOSED);
    setAnchor(null);
  }, []);

  // close on any outside interaction while open
  useEffect(() => {
    if (!menu.open) return;
    const onClick = () => close();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKey);
    document.addEventListener("scroll", onClick, true);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("scroll", onClick, true);
    };
  }, [menu.open, close]);

  // Keep the menu inside the window. Measured rather than assumed, because the
  // widget's window is barely taller than the menu itself. Runs before paint, so
  // the first position is never visible.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!menu.open || !el) return;
    setPos({
      left: Math.max(4, Math.min(menu.x, window.innerWidth - el.offsetWidth - 4)),
      top: Math.max(4, Math.min(menu.y, window.innerHeight - el.offsetHeight - 4)),
    });
  }, [menu]);

  // The flyout opens to the right of its item, or to the left when that would
  // leave the window, top-aligned with the item and kept inside vertically.
  useLayoutEffect(() => {
    const el = subRef.current;
    if (!anchor || !el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const right = anchor.right - 2;
    setSubPos({
      left: right + w <= window.innerWidth - 4 ? right : Math.max(4, anchor.left - w + 2),
      top: Math.max(4, Math.min(anchor.top - 5, window.innerHeight - h - 4)),
    });
  }, [anchor, prio]);

  // read the current class only when the flyout opens (one call, not per row)
  const target = menu.target;
  useEffect(() => {
    if (!anchor || !target) return;
    void getPriority(target.pid).then(setPrio, () => setPrio(null));
  }, [anchor, target]);

  const run = async (action: string, p: CtxTarget) => {
    try {
      if (action === "kill") {
        if (await confirm(t("confirm.kill", { name: p.name, pid: p.pid }))) {
          await killProcess(p.pid);
          toast.success(t("toast.killed", { name: p.name }));
        }
      } else if (action === "kill-tree") {
        if (await confirm(t("confirm.killTree", { name: p.name, pid: p.pid }))) {
          await killProcessTree(p.pid);
          toast.success(t("toast.treeKilled", { name: p.name }));
        }
      } else if (action === "suspend") {
        await suspendProcess(p.pid);
        toast.success(t("toast.suspended", { name: p.name }));
      } else if (action === "resume") {
        await resumeProcess(p.pid);
        toast.success(t("toast.resumed", { name: p.name }));
      } else if (action === "reveal") {
        await revealItemInDir(p.exe);
      } else if (action === "close-conn" && p.conn) {
        const { remote, local } = p.conn;
        if (await confirm(t("confirm.closeConn", { name: p.name, remote }))) {
          await closeConnection(p.pid, local, remote);
          toast.success(t("toast.connClosed", { remote }));
        }
      } else if (action === "block-net") {
        if (await confirm(t("confirm.blockNet", { name: p.name, exe: p.exe }))) {
          await blockProcessNet(p.pid, p.exe, p.name);
          toast.success(t("toast.netBlocked", { name: p.name }));
        }
      } else if (action === "block-ip" && p.conn) {
        const { host } = hostOf(p.conn.remote);
        if (await confirm(t("confirm.blockIp", { ip: host }))) {
          await blockRemoteIp(host);
          toast.success(t("toast.ipBlocked", { ip: host }));
        }
      } else if (action === "switch" && p.windowPid) {
        await switchToWindow(p.windowPid);
      } else if (action.startsWith("prio:")) {
        const cls = action.slice(5) as Priority;
        if (cls === "realtime" && !(await confirm(t("confirm.realtime", { name: p.name })))) return;
        const applied = await setPriority(p.pid, cls);
        const label = (id: Priority) => t(PRIORITIES.find((x) => x.id === id)!.key);
        if (applied === cls) toast.success(t("toast.priority", { name: p.name, prio: label(cls) }));
        else toast.warning(t("toast.priorityFallback", { name: p.name, prio: label(applied) }));
      } else if (action === "copy") {
        await writeText(`${p.name} (PID ${p.pid})`);
        toast.success(t("toast.copied"));
      }
    } catch (e) {
      toast.error(`Error: ${e}`);
    }
  };

  // What the last snapshot knows about the process: rows from other tables
  // (network, GPU, widget) don't carry its state.
  const live = target ? lookupProcess(target.pid) : undefined;
  const tgt: CtxTarget | null = target && {
    ...target,
    windowPid: target.windowPid ?? (live?.window_pid || undefined),
  };
  const suspended = live?.suspended ?? false;
  const conn = tgt?.conn;
  const remote = conn ? hostOf(conn.remote) : null;
  // TCP over IPv4 only: SetTcpEntry has no IPv6 equivalent
  const canClose =
    !!conn && !!remote && conn.protocol === "TCP" && !remote.v6 && !hostOf(conn.local).v6;

  const act = (action: string) => {
    close();
    if (tgt) run(action, tgt);
  };
  const openSub = (e: ReactMouseEvent<HTMLDivElement>) =>
    setAnchor(e.currentTarget.getBoundingClientRect());

  return (
    <Ctx.Provider value={open}>
      {children}
      {menu.open && tgt && (
        <div
          ref={ref}
          role="menu"
          className={PANEL}
          style={{ left: pos.left, top: pos.top }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          // hovering any other item closes the flyout
          onMouseOver={(e) => {
            if (!(e.target as HTMLElement).closest("[data-sub]")) setAnchor(null);
          }}
        >
          {tgt.windowPid !== undefined && (
            <>
              <Item onClick={() => act("switch")}>{t("menu.switchTo")}</Item>
              <Separator />
            </>
          )}
          <Item destructive onClick={() => act("kill")}>
            {t("menu.kill")}
          </Item>
          <Item destructive onClick={() => act("kill-tree")}>
            {t("menu.killTree")}
          </Item>
          <Separator />
          {suspended ? (
            <Item onClick={() => act("resume")}>{t("menu.resume")}</Item>
          ) : (
            <Item onClick={() => act("suspend")}>{t("menu.suspend")}</Item>
          )}
          <Item sub active={!!anchor} onMouseEnter={openSub} onClick={openSub}>
            {t("menu.priority")}
          </Item>
          <Separator />
          {conn && (
            <Item
              destructive
              disabled={!canClose}
              title={canClose ? undefined : t("menu.closeConn.only4")}
              onClick={() => act("close-conn")}
            >
              {t("menu.closeConn")}
            </Item>
          )}
          <Item
            destructive
            disabled={tgt.exe.length === 0}
            title={tgt.exe.length === 0 ? t("menu.blockNet.noExe") : tgt.exe}
            onClick={() => act("block-net")}
          >
            {t("menu.blockNet")}
          </Item>
          {remote && isRealHost(remote.host) && (
            <Item destructive onClick={() => act("block-ip")}>
              {t("menu.blockIp", { ip: remote.host })}
            </Item>
          )}
          <Separator />
          <Item disabled={tgt.exe.length === 0} onClick={() => act("reveal")}>
            {t("menu.reveal")}
          </Item>
          <Item onClick={() => act("copy")}>{t("menu.copy")}</Item>
        </div>
      )}
      {menu.open && tgt && anchor && (
        <div
          ref={subRef}
          role="menu"
          aria-label={t("menu.priority")}
          className={cn(PANEL, "min-w-44")}
          style={{ left: subPos.left, top: subPos.top }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          {PRIORITIES.map((p) => (
            <Item key={p.id} onClick={() => act(`prio:${p.id}`)}>
              <span className="mr-2 inline-block w-3" aria-hidden="true">
                {prio === p.id ? "✓" : ""}
              </span>
              {prio === p.id && <span className="sr-only">{t("prio.current")}</span>}
              {t(p.key)}
            </Item>
          ))}
        </div>
      )}
    </Ctx.Provider>
  );
}
