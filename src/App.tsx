import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { toast } from "sonner";
import { Sidebar } from "@/components/layout/Sidebar";
import { Topbar } from "@/components/layout/Topbar";
import { ConfirmProvider } from "@/components/process/ConfirmProvider";
import { ProcessMenuProvider } from "@/components/process/ProcessMenu";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useSnapshot } from "@/hooks/useSnapshot";
import { useI18n } from "@/lib/i18n";
import { TITLES, type TabId } from "@/lib/tabs";
import { openDetail } from "@/lib/detail";
import { setUiLanguage, takeLaunch } from "@/lib/tauri";
import { Overview } from "@/components/views/Overview";
import { Cpu } from "@/components/views/Cpu";
import { Memory } from "@/components/views/Memory";
import { Disk } from "@/components/views/Disk";
import { Network } from "@/components/views/Network";
import { Processes } from "@/components/views/Processes";
import { Services } from "@/components/views/Services";
import { Startup } from "@/components/views/Startup";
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
import { getSettings } from "@/lib/settings";
import type { History, Snapshot } from "@/lib/types";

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
  const { t, lang } = useI18n();
  // --pid asked for a process; opened once a snapshot shows whether it exists
  const [launchPid, setLaunchPid] = useState<number | null>(null);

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

  // Opened with --tab: that section wins over the start tab from Options.
  useEffect(() => {
    void takeLaunch().then((l) => {
      if (l.tab) setTab(l.tab as TabId);
      if (l.pid !== null) setLaunchPid(l.pid);
    });
  }, []);

  // Later launches with --pid reach the running window as this event.
  useEffect(() => {
    const un = listen<number>("open-pid", (e) => setLaunchPid(e.payload));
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
