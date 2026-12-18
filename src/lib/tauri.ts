import { invoke } from "@tauri-apps/api/core";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import type { FileInfo, StatsReport, HistoryEvent, DeviceInfo, DriverInfo, HardwareInfo, ModuleInfo, OpenFile, Snapshot, StartupItem, Program } from "./types";

// Typed wrappers around the backend commands (contract unchanged).
export const getSnapshot = () => invoke<Snapshot>("get_snapshot");
export const getIcon = (path: string) => invoke<string | null>("get_icon", { path });
export const killProcess = (pid: number) => invoke("kill_process", { pid });
export const killProcessTree = (pid: number) => invoke("kill_process_tree", { pid });
export const suspendProcess = (pid: number) => invoke("suspend_process", { pid });
export const resumeProcess = (pid: number) => invoke("resume_process", { pid });
export const closeConnection = (pid: number, local: string, remote: string) =>
  invoke("close_connection", { pid, local, remote });
export const blockProcessNet = (pid: number, exe: string, label: string) =>
  invoke("block_process_net", { pid, exe, label });
export const blockRemoteIp = (ip: string) => invoke("block_remote_ip", { ip });
export const removeFirewallRule = (id: number) => invoke("remove_firewall_rule", { id });
export const ejectDrive = (mount: string) => invoke("eject_drive", { mount });
export const getHistory = (after: number) => invoke<HistoryEvent[]>("get_history", { after });
export const clearHistory = () => invoke("clear_history");
export const fileInfo = (path: string) => invoke<FileInfo>("file_info", { path });
export const fileSha256 = (path: string) => invoke<string>("file_sha256", { path });
export const getStats = (rangeS: number) => invoke<StatsReport>("get_stats", { rangeS });
export const clearStats = () => invoke("clear_stats");
export const listDevices = () => invoke<DeviceInfo[]>("list_devices");
export const listDrivers = () => invoke<DriverInfo[]>("list_drivers");
export const listModules = (pid: number) => invoke<ModuleInfo[]>("list_modules", { pid });
export const listOpenFiles = () => invoke<OpenFile[]>("list_open_files");
export const closeFileHandle = (pid: number, path: string) =>
  invoke<number>("close_file_handle", { pid, path });
export const getHardwareInfo = () => invoke<HardwareInfo>("get_hardware_info");
// tab asked for with --tab on the first launch (null once taken)
// what the command line asked for (the first launch's; later ones arrive as the "launch" event)
export interface LaunchTarget {
  tab: string | null;
  pid: number | null;
  name: string | null;
  path: string | null;
  filter: string | null;
}
export const takeLaunch = () => invoke<LaunchTarget>("take_launch");
// admin rights: status, start the elevated helper now, and whether to ask at startup
export const getAdminStatus = () => invoke<{ elevated: boolean }>("get_admin_status");
export const elevate = () => invoke("elevate");
export const getElevateOnStart = () => invoke<boolean>("get_elevate_on_start");
export const setElevateOnStart = (enabled: boolean) => invoke("set_elevate_on_start", { enabled });
// started with --no-updates: no update check, whatever Options says
export const updatesLocked = () => invoke<boolean>("updates_locked");
// priority class by name: realtime, high, above, normal, below, idle
export type Priority = "realtime" | "high" | "above" | "normal" | "below" | "idle";
export const getPriority = (pid: number) => invoke<Priority>("get_priority", { pid });
// resolves to the class Windows applied (realtime can fall back to high)
export const setPriority = (pid: number, cls: Priority) =>
  invoke<Priority>("set_priority", { pid, class: cls });
// I/O and memory priority and efficiency mode (monitor/tuning.rs); "" = unreadable
export type IoPriority = "verylow" | "low" | "normal";
export type MemPriority = "verylow" | "low" | "medium" | "below" | "normal";
export interface Tuning {
  io: IoPriority | "high" | "";
  memory: MemPriority | "";
  eco: boolean;
}
export const getTuning = (pid: number) => invoke<Tuning>("get_tuning", { pid });
export const setTuning = (pid: number, kind: "io" | "memory" | "eco", value: string) =>
  invoke<void>("set_tuning", { pid, kind, value });
export const switchToWindow = (pid: number) => invoke("switch_to_window", { pid });
// Window submenu: the app window's state and restore / minimize / maximize / close
export type WindowState = "min" | "max" | "normal";
export const windowState = (pid: number) => invoke<WindowState | null>("window_state", { pid });
export const windowAction = (pid: number, action: "restore" | "minimize" | "maximize" | "close") =>
  invoke<void>("window_action", { pid, action });
export const runTask = (command: string, admin: boolean) => invoke("run_task", { command, admin });
// System section export: the page printed to a PDF, or image bytes (base64)
export const exportPdf = (path: string) => invoke("export_pdf", { path });
export const saveBytes = (path: string, data: string) => invoke("save_bytes", { path, data });
// start, stop, restart, or a start type: auto, delayed, manual, disabled
export const serviceControl = (name: string, action: string) =>
  invoke("service_control", { name, action });
export const listStartup = () => invoke<StartupItem[]>("list_startup");
export const setStartupEnabled = (id: string, enabled: boolean) =>
  invoke("set_startup_enabled", { id, enabled });
// removes the Run value, or sends the Startup folder file to the Recycle Bin
export const removeStartupItem = (id: string) => invoke("remove_startup_item", { id });
// global show/hide hotkey: Win32 modifier bits, virtual-key code, display label
export interface Hotkey {
  mods: number;
  vk: number;
  label: string;
}
export const getHotkey = () => invoke<Hotkey | null>("get_hotkey");
// rejects with "taken" when another app holds the combination
export const setHotkey = (hotkey: Hotkey | null) => invoke("set_hotkey", { hotkey });
// data folder when running portable, null otherwise
export const getPortable = () => invoke<string | null>("get_portable");
// installed programs; uninstall / repair run the program's own command
export const listPrograms = () => invoke<Program[]>("list_programs");
export const runUninstaller = (id: string, modify: boolean) => invoke("run_uninstaller", { id, modify });
// Regedit at a key ("HKEY_LOCAL_MACHINE\…" or HKLM / HKCU short forms)
export const openRegistry = (key: string) => invoke("open_registry", { key });
// Replace Task Manager (IFEO). ours: the value points at this .exe; other:
// another tool's replacement as registered. set_taskmgr fails with "admin"
// when nothing elevated can write HKLM, and with "other" when another tool's
// value is there and replace is false (replacing saves it to put back).
export interface TaskmgrStatus {
  ours: boolean;
  other: string | null;
}
export const taskmgrStatus = () => invoke<TaskmgrStatus>("taskmgr_status");
export const setTaskmgr = (on: boolean, replace = false) => invoke<void>("set_taskmgr", { on, replace });
// Windows' own Task Manager, even while replaced; "admin" when that needs the helper
export const openWindowsTaskmgr = () => invoke<void>("open_windows_taskmgr");

// debug log (resmonx.log in the data folder)
export const debugLogPath = () => invoke<string>("debug_log_path");
export const openMainTab = (tab: string) => invoke("open_main_tab", { tab });
export const getAutostart = () => invoke<boolean>("get_autostart");
export const setAutostart = (enabled: boolean) => invoke("set_autostart", { enabled });

// translated tray labels + window title (mirrors UiLabels in lib.rs)
export interface UiLabels {
  widget: string;
  showMain: string;
  autostart: string;
  quit: string;
  title: string;
}
export const setUiLanguage = (labels: UiLabels) => invoke("set_ui_language", { labels });

export { revealItemInDir, writeText };
