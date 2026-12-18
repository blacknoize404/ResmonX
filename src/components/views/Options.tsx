import { useEffect, useState, type ReactNode } from "react";
import { AlertRow } from "@/components/layout/AlertsButton";
import { Segmented } from "@/components/layout/Segmented";
import { Button } from "@/components/ui/button";
import { saveAlertSettings, useAlertSettings, DEFAULT_ALERTS } from "@/lib/alerts";
import { useI18n, type Lang } from "@/lib/i18n";
import {
  POLL_CHOICES,
  resetSettings,
  updateSettings,
  useSettings,
} from "@/lib/settings";
import { TITLES, type TabId } from "@/lib/tabs";
import {
  debugLogPath,
  revealItemInDir,
  getAutostart,
  getElevateOnStart,
  getPortable,
  setAutostart,
  setElevateOnStart,
  setTaskmgr,
  openWindowsTaskmgr,
  taskmgrStatus,
  updatesLocked,
  type TaskmgrStatus,
} from "@/lib/tauri";
import { useAdmin } from "@/lib/admin";
import { toast } from "sonner";
import { HotkeyField } from "@/components/layout/HotkeyField";
import { useConfirm } from "@/components/process/ConfirmProvider";
import { RulesEditor } from "./RulesEditor";

// label + explanation on the left, its control on the right
function Setting({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="opt-row">
      <div className="opt-text">
        <div className="opt-label">{label}</div>
        {hint && <div className="opt-hint">{hint}</div>}
      </div>
      <div className="opt-control">{children}</div>
    </div>
  );
}

function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <input
      type="checkbox"
      role="switch"
      aria-label={label}
      className="opt-switch"
      disabled={disabled}
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}

const START_TABS: TabId[] = [
  "overview",
  "cpu",
  "memory",
  "disk",
  "network",
  "processes",
  "services",
  "startup",
  "programs",
  "drivers",
  "history",
  "stats",
  "gpu",
  "battery",
  "hardware",
];

export function Options() {
  const { t, lang, setLang } = useI18n();
  const st = useSettings();
  const alerts = useAlertSettings();
  const [autostart, setAutostartState] = useState(false);
  // data folder when running portable: autostart would write to the registry
  const [portable, setPortable] = useState<string | null>(null);
  useEffect(() => {
    void getPortable().then(setPortable);
  }, []);
  const [elevateOnStart, setElevateOnStartState] = useState(true);
  // Task Manager replacement, read from the registry when the section opens
  const [tm, setTm] = useState<TaskmgrStatus | null>(null);
  const { elevated } = useAdmin();
  useEffect(() => {
    void taskmgrStatus().then(setTm);
  }, []);
  const confirm = useConfirm();
  const toggleTaskmgr = async (on: boolean) => {
    try {
      try {
        await setTaskmgr(on);
      } catch (e) {
        // another tool replaces it: only take over when asked, keeping its value
        if (String(e) !== "other" || !(await confirm(t("opt.taskmgrReplace", { cmd: tm?.other ?? "" })))) throw e;
        await setTaskmgr(on, true);
      }
      toast.success(t(on ? "opt.taskmgrOn" : "opt.taskmgrOff"));
    } catch (e) {
      const msg = String(e);
      if (msg !== "other") toast.error(msg === "admin" ? t("opt.taskmgrAdmin") : msg);
    }
    setTm(await taskmgrStatus());
  };
  const openOriginal = () =>
    openWindowsTaskmgr().catch((e) => {
      const msg = String(e);
      if (msg !== "cancelled") toast.error(msg === "admin" ? t("opt.taskmgrOpenAdmin") : msg);
    });
  const [locked, setLocked] = useState(false);

  // stored by the backend (it needs them before the page loads)
  useEffect(() => {
    void getElevateOnStart().then(setElevateOnStartState);
    void updatesLocked().then(setLocked);
  }, []);

  const toggleElevate = async (on: boolean) => {
    setElevateOnStartState(on);
    try {
      await setElevateOnStart(on);
    } catch {
      setElevateOnStartState(await getElevateOnStart());
    }
  };

  // the tray menu can toggle autostart too: read it when the section opens
  useEffect(() => {
    void getAutostart().then(setAutostartState);
  }, []);

  const toggleAutostart = async (on: boolean) => {
    setAutostartState(on);
    try {
      await setAutostart(on);
    } catch {
      setAutostartState(await getAutostart());
    }
  };

  return (
    <div className="options">
      <section>
        <h2 className="opt-group">{t("opt.general")}</h2>
        <Setting label={t("settings.language")}>
          <Segmented<Lang>
            label={t("settings.language")}
            value={lang}
            onChange={setLang}
            options={[
              { id: "es", label: "Español" },
              { id: "en", label: "English" },
            ]}
          />
        </Setting>
        {portable && (
          <Setting label={t("opt.portable")} hint={t("opt.portableHint", { dir: portable })}>
            <span className="mono opt-hint">{t("opt.portableOn")}</span>
          </Setting>
        )}
        <Setting
          label={t("settings.autostart")}
          hint={portable ? t("opt.autostartPortable") : t("settings.autostartHint")}
        >
          <Switch
            label={t("settings.autostart")}
            checked={autostart && !portable}
            disabled={!!portable}
            onChange={(v) => void toggleAutostart(v)}
          />
        </Setting>
        <Setting label={t("opt.hotkey")} hint={t("opt.hotkeyHint")}>
          <HotkeyField />
        </Setting>
        <Setting
          label={t("opt.taskmgr")}
          hint={
            portable
              ? t("opt.taskmgrPortable")
              : [
                  t("opt.taskmgrHint"),
                  tm?.other ? t("opt.taskmgrOther", { cmd: tm.other }) : "",
                  elevated === false ? t("opt.taskmgrAdmin") : "",
                ]
                  .filter(Boolean)
                  .join(" ")
          }
        >
          <Switch
            label={t("opt.taskmgr")}
            checked={!!tm?.ours}
            disabled={!tm || !!portable || (elevated === false && !tm.ours)}
            onChange={(v) => void toggleTaskmgr(v)}
          />
        </Setting>
        <Setting label={t("opt.taskmgrOpen")} hint={t("opt.taskmgrOpenHint")}>
          <Button variant="outline" size="sm" onClick={() => void openOriginal()}>
            {t("opt.taskmgrOpenBtn")}
          </Button>
        </Setting>
        <Setting label={t("opt.elevate")} hint={t("opt.elevateHint")}>
          <Switch
            label={t("opt.elevate")}
            checked={elevateOnStart}
            onChange={(v) => void toggleElevate(v)}
          />
        </Setting>
        <Setting
          label={t("opt.updates")}
          hint={locked ? t("opt.updatesLocked") : t("opt.updatesHint")}
        >
          <Switch
            label={t("opt.updates")}
            checked={st.checkUpdates && !locked}
            disabled={locked}
            onChange={(v) => updateSettings({ checkUpdates: v })}
          />
        </Setting>
        <Setting label={t("opt.startTab")} hint={t("opt.startTabHint")}>
          <select
            className="opt-select"
            aria-label={t("opt.startTab")}
            value={st.startTab}
            onChange={(e) => updateSettings({ startTab: e.target.value as TabId })}
          >
            {START_TABS.map((id) => (
              <option key={id} value={id}>
                {t(TITLES[id])}
              </option>
            ))}
          </select>
        </Setting>
      </section>

      <section>
        <h2 className="opt-group">{t("opt.support")}</h2>
        <Setting label={t("opt.log")} hint={t("opt.logHint")}>
          <Button variant="outline" size="sm" onClick={() => void debugLogPath().then(revealItemInDir)}>
            {t("opt.logOpen")}
          </Button>
        </Setting>
      </section>

      <section>
        <h2 className="opt-group">{t("opt.monitoring")}</h2>
        <Setting label={t("opt.poll")} hint={t("opt.pollHint")}>
          <select
            className="opt-select"
            aria-label={t("opt.poll")}
            value={st.pollMs}
            onChange={(e) => updateSettings({ pollMs: Number(e.target.value) })}
          >
            {POLL_CHOICES.map((ms) => (
              <option key={ms} value={ms}>
                {(ms / 1000).toLocaleString(lang)} s
              </option>
            ))}
          </select>
        </Setting>
      </section>

      <section>
        <h2 className="opt-group">{t("opt.display")}</h2>
        <Setting label={t("opt.heatmap")} hint={t("opt.heatmapHint")}>
          <Switch
            label={t("opt.heatmap")}
            checked={st.heatmap}
            onChange={(v) => updateSettings({ heatmap: v })}
          />
        </Setting>
        <Setting label={t("opt.groupApps")} hint={t("opt.groupAppsHint")}>
          <Switch
            label={t("opt.groupApps")}
            checked={st.groupApps}
            onChange={(v) => updateSettings({ groupApps: v })}
          />
        </Setting>
        <Setting label={t("opt.statusBar")} hint={t("opt.statusBarHint")}>
          <Switch
            label={t("opt.statusBar")}
            checked={st.statusBar}
            onChange={(v) => updateSettings({ statusBar: v })}
          />
        </Setting>
        <Setting label={t("opt.highlight")} hint={t("opt.highlightHint")}>
          <Switch
            label={t("opt.highlight")}
            checked={st.highlightChanges}
            onChange={(v) => updateSettings({ highlightChanges: v })}
          />
        </Setting>
        <Setting label={t("cpu.coreView")}>
          <Segmented
            label={t("cpu.coreView")}
            value={st.coreView}
            onChange={(v) => updateSettings({ coreView: v })}
            options={[
              { id: "bars", label: t("cpu.viewBars") },
              { id: "graphs", label: t("cpu.viewGraphs") },
            ]}
          />
        </Setting>
        <Setting label={t("proc.view")} hint={t("opt.treeHint")}>
          <Segmented
            label={t("proc.view")}
            value={st.processTree ? "tree" : "list"}
            onChange={(v) => updateSettings({ processTree: v === "tree" })}
            options={[
              { id: "list", label: t("proc.list") },
              { id: "tree", label: t("proc.tree") },
            ]}
          />
        </Setting>
      </section>

      <section>
        <h2 className="opt-group">{t("rules.title")}</h2>
        <p className="opt-hint opt-group-hint">{t("rules.desc")}</p>
        <RulesEditor />
      </section>

      <section>
        <h2 className="opt-group">{t("alerts.title")}</h2>
        <p className="opt-hint opt-group-hint">{t("alerts.desc")}</p>
        <div className="opt-alerts">
          <AlertRow
            label="CPU"
            rule={alerts.cpu}
            onChange={(r) => saveAlertSettings({ ...alerts, cpu: r })}
          />
          <AlertRow
            label="RAM"
            rule={alerts.mem}
            onChange={(r) => saveAlertSettings({ ...alerts, mem: r })}
          />
          <AlertRow
            label={t("alerts.disk")}
            rule={alerts.disk}
            onChange={(r) => saveAlertSettings({ ...alerts, disk: r })}
          />
        </div>
      </section>

      <div className="opt-footer">
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            resetSettings();
            saveAlertSettings(DEFAULT_ALERTS);
          }}
        >
          {t("opt.reset")}
        </Button>
        <span className="opt-hint">{t("opt.resetHint")}</span>
      </div>
    </div>
  );
}
