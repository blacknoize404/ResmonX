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
import { toast } from "sonner";
import { lookupProcess, lookupServices } from "@/hooks/useSnapshot";
import { emit } from "@tauri-apps/api/event";
import { setFilterIntent } from "@/lib/launchIntent";
import { openDetail } from "@/lib/detail";
import { addRule } from "@/lib/rules";
import { useConfirm } from "./ConfirmProvider";
import { lookup } from "./FileInfo";
import { Item, PANEL, Separator, fitFlyout, fitMenu } from "./menuParts";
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
  getTuning,
  setTuning,
  type Tuning,
  windowAction,
  windowState,
  type WindowState,
  writeText,
  type Priority,
} from "@/lib/tauri";
import type { MsgKey } from "@/lib/i18n";
import { useI18n } from "@/lib/i18n";
import type { CtxTarget } from "@/lib/types";
import { cn } from "@/lib/utils";

type SubKind = "prio" | "win" | "io" | "mem";

// One shared process menu for the whole app, opened on right-click. This avoids
// wrapping every table row in its own Radix ContextMenu (hundreds of instances
// re-rendering each poll tick — the migration's main CPU/RAM regression).
// `many`: a multi-selection the menu acts on as a whole
type OpenFn = (e: ReactMouseEvent | MouseEvent, target: CtxTarget, many?: CtxTarget[]) => void;
type KillManyFn = (targets: CtxTarget[]) => void;

const Ctx = createContext<OpenFn>(() => {});
const KillCtx = createContext<KillManyFn>(() => {});
export function useProcessMenu() {
  return useContext(Ctx);
}
// End several processes after one confirm (Delete in a table, the batch menu)
export function useKillMany() {
  return useContext(KillCtx);
}

interface MenuState {
  open: boolean;
  x: number;
  y: number;
  target: CtxTarget | null;
  many: CtxTarget[];
}

const CLOSED: MenuState = { open: false, x: 0, y: 0, target: null, many: [] };

// highest first, as Task Manager lists them
const IO_LEVELS: { id: string; key: MsgKey }[] = [
  { id: "normal", key: "prio.normal" },
  { id: "low", key: "prio.low" },
  { id: "verylow", key: "prio.veryLow" },
];
const MEM_LEVELS: { id: string; key: MsgKey }[] = [
  { id: "normal", key: "prio.normal" },
  { id: "below", key: "prio.below" },
  { id: "medium", key: "prio.medium" },
  { id: "low", key: "prio.low" },
  { id: "verylow", key: "prio.veryLow" },
];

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
  // which flyout is open (Priority or Window) and the window's current state
  const [subKind, setSubKind] = useState<SubKind>("prio");
  // I/O, memory priority and efficiency mode, read once when the menu opens
  const [tuning, setTuningState] = useState<Tuning | null>(null);
  const [winState, setWinState] = useState<WindowState | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);

  const open = useCallback<OpenFn>((e, target, many) => {
    setTuningState(null);
    if (!many || many.length < 2) void getTuning(target.pid).then(setTuningState, () => {});
    setMenu({ open: true, x: e.clientX, y: e.clientY, target, many: many && many.length > 1 ? many : [] });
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
    setPos(fitMenu(menu.x, menu.y, el));
  }, [menu]);

  // The flyout opens to the right of its item, or to the left when that would
  // leave the window, top-aligned with the item and kept inside vertically.
  useLayoutEffect(() => {
    const el = subRef.current;
    if (!anchor || !el) return;
    setSubPos(fitFlyout(anchor, el));
  }, [anchor, prio, subKind, winState]);

  // read the current class only when the flyout opens (one call, not per row)
  const target = menu.target;
  const many = menu.many;
  useEffect(() => {
    if (!anchor || !target || many.length) return;
    if (subKind === "prio") void getPriority(target.pid).then(setPrio, () => setPrio(null));
    else {
      const w = target.windowPid ?? lookupProcess(target.pid)?.window_pid;
      setWinState(null);
      if (w) void windowState(w).then(setWinState, () => setWinState(null));
    }
  }, [anchor, target, many, subKind]);

  // One action over several processes: every call runs, then one toast says
  // how many worked and the first error, if any.
  const runMany = async (list: CtxTarget[], fn: (p: CtxTarget) => Promise<unknown>, done: MsgKey) => {
    const res = await Promise.allSettled(list.map(fn));
    const failed = res.filter((x): x is PromiseRejectedResult => x.status === "rejected");
    const ok = list.length - failed.length;
    if (ok) toast.success(t(done, { n: ok }));
    if (failed.length) toast.error(t("toast.batchFailed", { n: failed.length, err: String(failed[0].reason) }));
  };
  const killMany = useCallback<KillManyFn>(
    (list) => {
      void (async () => {
        if (list.length === 1) return run("kill", list[0]);
        const names = [...new Set(list.map((p) => p.name))].slice(0, 6).join(", ");
        if (!(await confirm(t("confirm.killMany", { n: list.length, names })))) return;
        await runMany(list, (p) => killProcess(p.pid), "toast.killedMany");
      })();
    },
    // run/runMany only read t and confirm
    [confirm, t],
  );
  const actMany = async (action: string) => {
    close();
    const list = many;
    if (action === "kill") return killMany(list);
    if (action === "suspend")
      return runMany(list.filter((p) => !lookupProcess(p.pid)?.suspended), (p) => suspendProcess(p.pid), "toast.suspendedMany");
    if (action === "resume")
      return runMany(list.filter((p) => lookupProcess(p.pid)?.suspended), (p) => resumeProcess(p.pid), "toast.resumedMany");
    if (action === "copy") {
      await writeText(list.map((p) => `${p.name} (PID ${p.pid})`).join("\n"));
      return toast.success(t("toast.copied"));
    }
    if (action.startsWith("prio:")) {
      const cls = action.slice(5) as Priority;
      if (cls === "realtime" && !(await confirm(t("confirm.realtimeMany", { n: list.length })))) return;
      return runMany(list, (p) => setPriority(p.pid, cls), "toast.priorityMany");
    }
  };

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
      } else if (action === "services") {
        // Services filtered by this PID: every service the process hosts
        setFilterIntent("services", String(p.pid));
        await emit("switch-tab", "services");
      } else if (action === "switch" && p.windowPid) {
        await switchToWindow(p.windowPid);
      } else if (action.startsWith("io:") || action.startsWith("mem:") || action === "eco") {
        const [kind, value] =
          action === "eco"
            ? (["eco", tuning?.eco ? "off" : "on"] as const)
            : ([action.startsWith("io:") ? "io" : "memory", action.slice(action.indexOf(":") + 1)] as const);
        await setTuning(p.pid, kind, value);
        toast.success(
          kind === "eco"
            ? t(value === "on" ? "toast.ecoOn" : "toast.ecoOff", { name: p.name })
            : t("toast.tuned", { name: p.name }),
        );
      } else if (action === "add-rule") {
        // a rule with what the process has now, to edit in Options
        const priority = await getPriority(p.pid).catch(() => undefined);
        const io = tuning?.io && tuning.io !== "high" ? tuning.io : undefined;
        const rule = addRule(p.name, { priority, io, memory: tuning?.memory || undefined, eco: tuning?.eco || undefined });
        if (rule)
          toast.success(t("toast.ruleAdded", { exe: rule.exe }), {
            action: { label: t("toast.ruleEdit"), onClick: () => void emit("switch-tab", "options") },
          });
      } else if (action.startsWith("win:") && p.windowPid) {
        await windowAction(p.windowPid, action.slice(4) as "restore" | "minimize" | "maximize" | "close");
      } else if (action.startsWith("prio:")) {
        const cls = action.slice(5) as Priority;
        if (cls === "realtime" && !(await confirm(t("confirm.realtime", { name: p.name })))) return;
        const applied = await setPriority(p.pid, cls);
        const label = (id: Priority) => t(PRIORITIES.find((x) => x.id === id)!.key);
        if (applied === cls) toast.success(t("toast.priority", { name: p.name, prio: label(cls) }));
        else toast.warning(t("toast.priorityFallback", { name: p.name, prio: label(applied) }));
      } else if (action === "vt" || action === "web") {
        await lookup(action, p.exe, lookupProcess(p.pid)?.company ?? "", t);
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
    if (many.length) return void actMany(action);
    close();
    if (action === "details" && tgt) return openDetail(tgt.pid);
    if (tgt) run(action, tgt);
  };
  const openSub = (kind: SubKind) => (e: ReactMouseEvent<HTMLDivElement>) => {
    setSubKind(kind);
    setAnchor(e.currentTarget.getBoundingClientRect());
  };

  return (
    <Ctx.Provider value={open}>
      <KillCtx.Provider value={killMany}>
      {children}
      {menu.open && tgt && many.length > 0 && (
        <div
          ref={ref}
          role="menu"
          aria-label={t("menu.selectedN", { n: many.length })}
          className={PANEL}
          style={{ left: pos.left, top: pos.top }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          onMouseOver={(e) => {
            if (!(e.target as HTMLElement).closest("[data-sub]")) setAnchor(null);
          }}
        >
          <div className="menu-caption">{t("menu.selectedN", { n: many.length })}</div>
          <Separator />
          <Item destructive onClick={() => act("kill")}>
            {t("menu.killN", { n: many.length })}
          </Item>
          <Separator />
          {many.some((p) => !lookupProcess(p.pid)?.suspended) && (
            <Item onClick={() => act("suspend")}>{t("menu.suspend")}</Item>
          )}
          {many.some((p) => lookupProcess(p.pid)?.suspended) && (
            <Item onClick={() => act("resume")}>{t("menu.resume")}</Item>
          )}
          <Item
            sub
            active={!!anchor && subKind === "prio"}
            onMouseEnter={openSub("prio")}
            onClick={openSub("prio")}
          >
            {t("menu.priority")}
          </Item>
          <Separator />
          <Item onClick={() => act("copy")}>{t("menu.copy")}</Item>
        </div>
      )}
      {menu.open && tgt && many.length === 0 && (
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
          <Item onClick={() => act("details")}>{t("menu.details")}</Item>
          <Separator />
          {tgt.windowPid !== undefined && (
            <>
              <Item onClick={() => act("switch")}>{t("menu.switchTo")}</Item>
              <Item
                sub
                active={!!anchor && subKind === "win"}
                onMouseEnter={openSub("win")}
                onClick={openSub("win")}
              >
                {t("menu.window")}
              </Item>
              <Separator />
            </>
          )}
          {lookupServices(tgt.pid).length > 0 && (
            <>
              <Item onClick={() => act("services")}>
                {t("menu.goToService", { n: lookupServices(tgt.pid).length })}
              </Item>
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
          <Item
            sub
            active={!!anchor && subKind === "prio"}
            onMouseEnter={openSub("prio")}
            onClick={openSub("prio")}
          >
            {t("menu.priority")}
          </Item>
          <Item
            sub
            active={!!anchor && subKind === "io"}
            onMouseEnter={openSub("io")}
            onClick={openSub("io")}
          >
            {t("menu.ioPriority")}
          </Item>
          <Item
            sub
            active={!!anchor && subKind === "mem"}
            onMouseEnter={openSub("mem")}
            onClick={openSub("mem")}
          >
            {t("menu.memPriority")}
          </Item>
          <Item onClick={() => act("eco")}>
            <span className="mr-2 inline-block w-3" aria-hidden="true">
              {tuning?.eco ? "✓" : ""}
            </span>
            {t("menu.eco")}
          </Item>
          <Item onClick={() => act("add-rule")}>{t("menu.addRule")}</Item>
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
          <Item disabled={tgt.exe.length === 0} onClick={() => act("vt")}>
            {t("file.virusTotal")}
          </Item>
          <Item disabled={tgt.exe.length === 0} onClick={() => act("web")}>
            {t("file.searchWeb")}
          </Item>
          <Item onClick={() => act("copy")}>{t("menu.copy")}</Item>
        </div>
      )}
      {menu.open && tgt && anchor && subKind === "win" && (
        <div
          ref={subRef}
          role="menu"
          aria-label={t("menu.window")}
          className={cn(PANEL, "min-w-44")}
          style={{ left: subPos.left, top: subPos.top }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          <Item disabled={winState === "normal"} onClick={() => act("win:restore")}>
            {t("menu.winRestore")}
          </Item>
          <Item disabled={winState === "min"} onClick={() => act("win:minimize")}>
            {t("menu.winMinimize")}
          </Item>
          <Item disabled={winState === "max"} onClick={() => act("win:maximize")}>
            {t("menu.winMaximize")}
          </Item>
          <Separator />
          <Item onClick={() => act("win:close")}>{t("menu.winClose")}</Item>
        </div>
      )}
      {menu.open && tgt && anchor && (subKind === "io" || subKind === "mem") && (
        <div
          ref={subRef}
          role="menu"
          aria-label={t(subKind === "io" ? "menu.ioPriority" : "menu.memPriority")}
          className={cn(PANEL, "min-w-44")}
          style={{ left: subPos.left, top: subPos.top }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          {(subKind === "io" ? IO_LEVELS : MEM_LEVELS).map((l) => {
            const cur = (subKind === "io" ? tuning?.io : tuning?.memory) === l.id;
            return (
              <Item key={l.id} onClick={() => act(`${subKind}:${l.id}`)}>
                <span className="mr-2 inline-block w-3" aria-hidden="true">
                  {cur ? "✓" : ""}
                </span>
                {cur && <span className="sr-only">{t("prio.current")}</span>}
                {t(l.key)}
              </Item>
            );
          })}
        </div>
      )}
      {menu.open && tgt && anchor && subKind === "prio" && (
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
      </KillCtx.Provider>
    </Ctx.Provider>
  );
}
