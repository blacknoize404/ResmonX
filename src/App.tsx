import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { toast } from "sonner";
import { Sidebar, TAB_ORDER } from "@/components/layout/Sidebar";
import { useShortcuts } from "@/lib/shortcuts";
import { applyRules } from "@/lib/rules";
import { Topbar } from "@/components/layout/Topbar";
import { ConfirmProvider } from "@/components/process/ConfirmProvider";
import { ProcessMenuProvider } from "@/components/process/ProcessMenu";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useSnapshot } from "@/hooks/useSnapshot";
import { useI18n } from "@/lib/i18n";
import { TITLES, type TabId } from "@/lib/tabs";
import { openDetail } from "@/lib/detail";
import { setFilterIntent } from "@/lib/launchIntent";
import { setUiLanguage, takeLaunch, type LaunchTarget } from "@/lib/tauri";
import { Overview } from "@/components/views/Overview";
import { Cpu } from "@/components/views/Cpu";
import { Memory } from "@/components/views/Memory";
import { Disk } from "@/components/views/Disk";
import { Network } from "@/components/views/Network";
import { Processes } from "@/components/views/Processes";
import { Services } from "@/components/views/Services";
import { Startup } from "@/components/views/Startup";
import { Programs } from "@/components/views/Programs";
import { Drivers } from "@/components/views/Drivers";
import { HistoryView } from "@/components/views/HistoryView";
import { Stats } from "@/components/views/Stats";
import { SectionSkeleton } from "@/components/ui/skeleton";
import { ProcessDetail } from "@/components/process/ProcessDetail";
import { FileDetail } from "@/components/process/FileInfo";
import { Gpu } from "@/components/views/Gpu";
import { Battery } from "@/components/views/Battery";
import { Hardware } from "@/components/views/Hardware";
import { Options } from "@/components/views/Options";
import { getSettings, useSettings } from "@/lib/settings";
import type { History, Snapshot } from "@/lib/types";
import { StatusBar } from "@/components/layout/StatusBar";

// table a --filter goes to, per section (DataTable columnsKey / filterKey)
const FILTER_KEYS: Partial<Record<TabId, string>> = {
  processes: "processes",
  services: "services",
  startup: "startup",
  programs: "programs",
  drivers: "drivers",
  history: "history",
  disk: "openfiles",
};

function ViewSwitch({
  tab,
  snapshot,
  history,
}: {
  tab: TabId;
  snapshot: Snapshot;
  history: History;
}) {
  switch (tab) {
    case "overview":
      return <Overview snapshot={snapshot} history={history} />;
    case "cpu":
      return <Cpu snapshot={snapshot} history={history} />;
    case "memory":
      return <Memory snapshot={snapshot} history={history} />;
    case "disk":
      return <Disk snapshot={snapshot} history={history} />;
    case "network":
      return <Network snapshot={snapshot} history={history} />;
    case "processes":
      return <Processes snapshot={snapshot} history={history} />;
    case "services":
      return <Services snapshot={snapshot} history={history} />;
    case "programs":
      return <Programs />;
    case "startup":
      return <Startup />;
    case "drivers":
      return <Drivers />;
    case "history":
      return <HistoryView snapshot={snapshot} history={history} />;
    case "stats":
      return <Stats />;
    case "gpu":
      return <Gpu snapshot={snapshot} history={history} />;
    case "battery":
      return <Battery snapshot={snapshot} history={history} />;
    case "hardware":
      return <Hardware />;
    case "options":
      return <Options />;
    default:
      return null;
  }
}

export default function App() {
  const [tab, setTab] = useState<TabId>(() => getSettings().startTab);
  const { snapshot, history } = useSnapshot();
  useShortcuts(TAB_ORDER, tab, setTab);
  // per-program rules act on processes as they appear
  useEffect(() => {
    if (snapshot) applyRules(snapshot.processes);
  }, [snapshot]);
  const { t, lang } = useI18n();
  const { statusBar } = useSettings();
  // --pid asked for a process; opened once a snapshot shows whether it exists
  const [launchPid, setLaunchPid] = useState<number | null>(null);
  // --name waits for a snapshot too: one match opens it, several filter Processes
  const [launchName, setLaunchName] = useState<string | null>(null);

  // Retitle the tray menu and the window on startup and language change.
  useEffect(() => {
    void setUiLanguage({
      widget: t("tray.widget"),
      showMain: t("tray.show"),
      autostart: t("settings.autostart"),
      quit: t("tray.quit"),
      title: t("title.main"),
    });
  }, [lang, t]);

  // Suppress the WebView's native context menu everywhere except text inputs
  // (Radix row menus handle their own preventDefault).
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea")) return;
      e.preventDefault();
    };
    document.addEventListener("contextmenu", handler);
    return () => document.removeEventListener("contextmenu", handler);
  }, []);

  // What the command line asks for: the first launch's on mount, later
  // launches' through the "launch" event. --tab wins over the start tab.
  useEffect(() => {
    const apply = (l: LaunchTarget) => {
      if (l.path) {
        setTab("disk");
        setFilterIntent("openfiles", l.path);
      } else if (l.tab) {
        setTab(l.tab as TabId);
      }
      if (l.filter) setFilterIntent(FILTER_KEYS[(l.tab ?? "processes") as TabId] ?? "processes", l.filter);
      if (l.pid !== null) setLaunchPid(l.pid);
      if (l.name) setLaunchName(l.name);
    };
    void takeLaunch().then(apply);
    const un = listen<LaunchTarget>("launch", (e) => apply(e.payload));
    return () => {
      void un.then((f) => f());
    };
  }, []);

  useEffect(() => {
    if (launchPid === null || !snapshot) return;
    if (snapshot.processes.some((p) => p.pid === launchPid)) openDetail(launchPid);
    else toast.error(t("detail.noPid", { pid: launchPid }));
    setLaunchPid(null);
  }, [launchPid, snapshot, t]);

  useEffect(() => {
    if (launchName === null || !snapshot) return;
    const want = launchName.toLowerCase().replace(/\.exe$/, "");
    const hits = snapshot.processes.filter((p) => p.name.toLowerCase().replace(/\.exe$/, "") === want);
    if (hits.length === 1) openDetail(hits[0].pid);
    else if (hits.length > 1) {
      setTab("processes");
      setFilterIntent("processes", launchName);
    } else toast.error(t("detail.noName", { name: launchName }));
    setLaunchName(null);
  }, [launchName, snapshot, t]);

  // The widget's row clicks (and later launches with --tab) switch tabs.
  useEffect(() => {
    const un = listen<string>("switch-tab", (e) => setTab(e.payload as TabId));
    return () => {
      void un.then((f) => f());
    };
  }, []);

  return (
    <ConfirmProvider>
      <ProcessMenuProvider>
        <TooltipProvider delayDuration={200}>
          <div className="app-shell">
            <Sidebar active={tab} onSelect={setTab} />
            <div className="main-area">
              <Topbar title={t(TITLES[tab])} snapshot={snapshot} />
              <main className="content">
                {snapshot ? <ViewSwitch tab={tab} snapshot={snapshot} history={history} /> : <SectionSkeleton />}
              </main>
              {snapshot && statusBar && <StatusBar snapshot={snapshot} />}
            </div>
          </div>
          {snapshot && <ProcessDetail snapshot={snapshot} />}
          <FileDetail />
        </TooltipProvider>
      </ProcessMenuProvider>
      <Toaster position="bottom-right" />
    </ConfirmProvider>
  );
}
